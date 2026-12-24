// The logins and signing keys published in this repo must only work in development.
const { spawn } = require("child_process");
const jwt = require("jsonwebtoken");
const { MongoMemoryServer } = require("mongodb-memory-server");

const PUBLISHED_KEYS = ["vantage_credit_secret_key_2026", "change_this_in_production"];
const LOGINS = { admin: "Admin@123", dla1: "Dla@123", lender1: "Lender@123", user1: "User@123" };
let failures = 0;
let nextPort = 5610;

function check(name, ok, got) {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` (got ${JSON.stringify(got)})`}`);
}

// Starts the real server, runs fn(api), then stops it.
async function withServer(uri, settings, fn) {
  const port = nextPort++;
  const env = { ...process.env, PORT: port, MONGODB_URI: uri };
  for (const name of Object.keys(env)) if (/^(NODE_ENV|JWT_SECRET|SEED_)/.test(name)) env[name] = "";
  const server = spawn("node", ["server.js"], { cwd: __dirname, env: { ...env, ...settings }, stdio: "ignore" });
  const api = async (method, path, { token, body } = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) },
      body: body && JSON.stringify(body),
    });
    return res.status;
  };
  const login = (username, password) => api("POST", "/api/auth/login", { body: { username, password } });
  try {
    for (let i = 0; i < 150; i++) {
      if (await api("GET", "/health").then((s) => s === 200, () => false)) break;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    await fn({ api, login });
  } finally {
    server.kill();
    await new Promise((resolve) => server.once("exit", resolve));
  }
}

async function freshDatabase(uri) {
  await withServer(uri, {}, async ({ api, login }) => {
    for (const [name, password] of Object.entries(LOGINS)) {
      const status = await login(name, password);
      check(`no settings: the published ${name} login is refused`, status === 401, status);
    }
    for (const key of PUBLISHED_KEYS) {
      const token = jwt.sign({ sub: "x", username: "admin", role: "ADMIN" }, key);
      const status = await api("GET", "/api/auth/me", { token });
      check(`no settings: a token signed with "${key.slice(0, 7)}..." is refused`, status === 401, status);
    }
  });
  await withServer(uri, { JWT_SECRET: PUBLISHED_KEYS[1], SEED_ADMIN_PASSWORD: LOGINS.admin }, async ({ api, login }) => {
    const token = jwt.sign({ sub: "x", username: "admin", role: "ADMIN" }, PUBLISHED_KEYS[1]);
    let status = await api("GET", "/api/auth/me", { token });
    check("published key set by hand: a token signed with it is refused", status === 401, status);
    status = await login("admin", LOGINS.admin);
    check("published password set by hand: it is refused", status === 401, status);
  });
  await withServer(uri, { SEED_ADMIN_PASSWORD: "my-own-password" }, async ({ login }) => {
    const status = await login("admin", "my-own-password");
    check("setting SEED_ADMIN_PASSWORD later opens the admin login", status === 200, status);
  });
  await withServer(uri, { SEED_ADMIN_PASSWORD: "another-one" }, async ({ login }) => {
    const status = await login("admin", "my-own-password");
    check("a password you already chose is not overwritten", status === 200, status);
  });
}

async function renamedAdmin(uri) {
  await withServer(uri, { SEED_ADMIN_USERNAME: "root", SEED_ADMIN_PASSWORD: "my-own-password" }, async ({ login }) => {
    let status = await login("root", "my-own-password");
    check("renamed admin: your own login works", status === 200, status);
    status = await login("admin", LOGINS.admin);
    check("renamed admin: the published admin login is refused", status === 401, status);
  });
}

async function oldDatabase(uri) {
  await withServer(uri, { NODE_ENV: "development" }, async ({ api, login }) => {
    for (const [name, password] of Object.entries(LOGINS)) {
      const status = await login(name, password);
      check(`development: the ${name} demo login still works`, status === 200, status);
    }
    const token = jwt.sign({ sub: "x", username: "admin", role: "ADMIN" }, PUBLISHED_KEYS[0]);
    const status = await api("GET", "/api/auth/me", { token });
    check("development: logins survive a restart without JWT_SECRET", status === 200, status);
  });
  await withServer(uri, { SEED_ADMIN_PASSWORD: "my-own-password" }, async ({ login }) => {
    let status = await login("admin", LOGINS.admin);
    check("existing database: the published admin login stops working", status === 401, status);
    status = await login("admin", "my-own-password");
    check("existing database: your own admin password works", status === 200, status);
    status = await login("user1", LOGINS.user1);
    check("existing database: the published user1 login stops working", status === 401, status);
  });
}

(async () => {
  const mongod = await MongoMemoryServer.create();
  try {
    await Promise.all([freshDatabase(mongod.getUri("fresh")), oldDatabase(mongod.getUri("old")), renamedAdmin(mongod.getUri("renamed"))]);
  } catch (err) {
    failures++;
    console.error(err);
  } finally {
    await mongod.stop();
  }
  console.log(failures ? `${failures} failed` : "all passed");
  process.exit(failures ? 1 : 0);
})();
