import jwt from "jsonwebtoken";
import { randomBytes } from "crypto";

const OAUTH_STATE_EXPIRY = "10m";

export function createOAuthState(provider, secret = process.env.JWT_SECRET) {
  if (!secret) throw new Error("JWT_SECRET is required for OAuth state.");
  return jwt.sign(
    {
      purpose: "oauth_state",
      provider,
      nonce: randomBytes(16).toString("hex"),
    },
    secret,
    { expiresIn: OAUTH_STATE_EXPIRY },
  );
}

export function verifyOAuthState(
  stateToken,
  expectedProvider,
  secret = process.env.JWT_SECRET,
) {
  if (!stateToken || typeof stateToken !== "string" || !secret) {
    return false;
  }
  try {
    const decoded = jwt.verify(stateToken, secret);
    return (
      decoded?.purpose === "oauth_state" &&
      decoded?.provider === expectedProvider &&
      typeof decoded?.nonce === "string"
    );
  } catch {
    return false;
  }
}
