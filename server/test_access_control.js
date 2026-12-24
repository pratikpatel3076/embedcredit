// Two self-registered consumers: bob must not reach anything that belongs to alice.
const { spawn } = require("child_process");
const { MongoMemoryServer } = require("mongodb-memory-server");

const PORT = 5000 + Math.floor(Math.random() * 900) + 50;
let failures = 0;

async function api(method, path, token, body, headers = {}) {
  const res = await fetch(`http://127.0.0.1:${PORT}/api${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }), ...headers },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

function check(name, ok, detail) {
  if (!ok) failures++;
  console.log(`${ok ? "✓" : "✗"} ${name} [${detail}]`);
}

async function run() {
  const register = async (username, pan) =>
    (await api("POST", "/auth/register", null, { username, password: "pw-123456", pan })).body;
  const alice = await register("alice", "AAAPA1111A");
  const bob = await register("bob", "BBBPB2222B");
  const aliceId = alice.user.userId;
  const [A, B] = [alice.token, bob.token];

  await api("POST", "/consents", A, { consentType: "AA_FINANCIAL_DATA" });
  const intent = (await api("POST", "/loan-intents", A, { purpose: "personal", requestedAmount: 50000, preferredTenure: 12 })).body.intent;
  const offers = (await api("POST", `/loan-intents/${intent.id}/find-offers`, A)).body.offers;
  const loan = (await api("POST", `/offers/${offers[0].id}/select`, A)).body.application.id;
  const account = (await api("GET", "/credit/account", A)).body.account.id;
  await api("POST", "/credit/drawdown", A, { amount: 20000, tenure: 6 }, { "Idempotency-Key": "alice-1" });

  let r = await api("GET", `/consents?userId=${aliceId}`, B);
  check("consents of another user are not listed", !r.body.some((c) => c.userId === aliceId), r.status);
  r = await api("POST", "/consents", B, { userId: aliceId, consentType: "AA_FINANCIAL_DATA" });
  check("consent is not granted in another user's name", r.body.consent.userId === bob.user.userId, r.status);
  r = await api("GET", `/loan-intents/${intent.id}/offers`, B);
  check("offers of another user are not listed", r.body.length === 0, r.status);
  for (const [method, path, body] of [
    ["POST", `/loan-intents/${intent.id}/find-offers`],
    ["POST", `/offers/${offers[1].id}/select`],
    ["GET", `/loans/${loan}`],
    ["GET", `/loans/${loan}/repayment-schedule`],
    ["GET", `/loans/${loan}/repayments`],
    ["POST", `/loans/${loan}/repay`, { amount: 1 }],
    ["POST", `/loans/${loan}/foreclose`, {}],
    ["GET", `/credit/balance?accountId=${account}`],
    ["POST", "/credit/check", { accountId: account, amount: 1 }],
  ]) {
    r = await api(method, path, B, body);
    check(`${method} ${path} is refused`, r.status === 403 || r.status === 404, r.status);
  }

  await api("POST", "/credit/repayment", B, { accountId: account, userId: aliceId, amount: 5000, idempotencyKey: "bob-1" });
  r = await api("GET", "/credit/balance", A);
  check("another user cannot reduce the debt", r.body.utilizedCredit === 20000, r.body.utilizedCredit);
  await api("PUT", "/profile", B, { pan: "AAAPA1111A" });
  r = await api("GET", "/my-loans", B);
  check("typing another user's PAN does not reveal their loans", r.body.total === 0, r.body.total);

  r = await api("GET", `/loans/${loan}`, A);
  check("the owner still reads the loan", r.status === 200, r.status);
  r = await api("POST", "/credit/repayment", A, { accountId: account, amount: 5000, idempotencyKey: "alice-2" });
  check("the owner still repays", r.status === 200, r.status);
  r = await api("GET", "/my-loans", A);
  check("the owner still lists their loans", r.body.total === 2, r.body.total);
}

(async () => {
  const mongod = await MongoMemoryServer.create();
  const server = spawn("node", ["server.js"], {
    cwd: __dirname,
    env: { ...process.env, PORT, MONGODB_URI: mongod.getUri("access_control"), JWT_SECRET: "test" },
    stdio: "ignore",
  });
  try {
    for (let i = 0; i < 100; i++) {
      if (await api("GET", "/health").then((r) => r.status === 200, () => false)) break;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    await run();
  } catch (err) {
    failures++;
    console.error(err);
  } finally {
    server.kill();
    await mongod.stop();
  }
  console.log(failures ? `${failures} failed` : "all passed");
  process.exit(failures ? 1 : 0);
})();
