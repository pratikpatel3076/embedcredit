const crypto = require("crypto");

// These keys are published in this repo, so anyone could sign a token with them.
const PUBLISHED = ["vantage_credit_secret_key_2026", "change_this_in_production"];

let secret = process.env.JWT_SECRET || PUBLISHED[0];
if (process.env.NODE_ENV !== "development" && PUBLISHED.includes(secret)) {
  secret = crypto.randomBytes(32).toString("hex");
  console.warn("[auth] JWT_SECRET is not set to a private value: using a random one, so a restart logs everyone out");
}

module.exports = secret;
