import assert from "node:assert/strict";
import test from "node:test";
import { createRateLimiter } from "../lib/rateLimit.js";
import { isProduction, validateEnv } from "../lib/envCheck.js";
import { createOAuthState, verifyOAuthState } from "../lib/oauthState.js";

function createMockRes() {
  const headers = {};
  let statusCode = 200;
  let body = null;
  return {
    headers,
    get statusCode() {
      return statusCode;
    },
    get body() {
      return body;
    },
    set(key, value) {
      headers[key] = value;
    },
    status(code) {
      statusCode = code;
      return this;
    },
    json(payload) {
      body = payload;
      return this;
    },
  };
}

test("rate limiter allows requests within limit and blocks excess with 429", () => {
  const limiter = createRateLimiter({ windowMs: 60_000, max: 2 });
  let nextCount = 0;
  const req = { ip: "127.0.0.1" };

  const res1 = createMockRes();
  limiter(req, res1, () => {
    nextCount += 1;
  });
  const res2 = createMockRes();
  limiter(req, res2, () => {
    nextCount += 1;
  });
  const res3 = createMockRes();
  limiter(req, res3, () => {
    nextCount += 1;
  });

  assert.equal(nextCount, 2);
  assert.equal(res3.statusCode, 429);
  assert.ok(Number(res3.headers["Retry-After"]) >= 1);
  assert.match(res3.body.error, /Too many requests/);
});

test("validateEnv accepts complete valid env and rejects missing or weak values", () => {
  const valid = {
    JWT_SECRET: "this-is-a-strong-secret-key",
    DB_HOST: "db.example.com",
    DB_USER: "app",
    DB_PASSWORD: "secret",
    DB_NAME: "loom",
    FRONTEND_URL: "https://loom-canvas.example.com",
  };
  assert.equal(validateEnv(valid), true);
  assert.throws(() => validateEnv({ ...valid, DB_HOST: "" }), /DB_HOST/);
  assert.throws(
    () => validateEnv({ ...valid, JWT_SECRET: "short" }),
    /at least 16 characters/,
  );
  assert.throws(
    () => validateEnv({ ...valid, FRONTEND_URL: "ftp://bad-origin.example" }),
    /Invalid FRONTEND_URL/,
  );
  assert.equal(isProduction({ NODE_ENV: "production" }), true);
  assert.equal(isProduction({ NODE_ENV: "development" }), false);
});

test("OAuth state tokens validate provider and reject tampering", () => {
  const secret = "oauth-test-secret-key-1234";
  const token = createOAuthState("google", secret);
  assert.equal(verifyOAuthState(token, "google", secret), true);
  assert.equal(verifyOAuthState(token, "github", secret), false);
  assert.equal(verifyOAuthState(`${token}x`, "google", secret), false);
  assert.equal(verifyOAuthState("", "google", secret), false);
});
