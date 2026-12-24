const REQUIRED_ENV_VARS = [
  "JWT_SECRET",
  "DB_HOST",
  "DB_USER",
  "DB_PASSWORD",
  "DB_NAME",
];

export function validateEnv(env = process.env) {
  const missing = REQUIRED_ENV_VARS.filter((key) => {
    const value = env[key];
    return typeof value !== "string" || !value.trim();
  });

  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variables: ${missing.join(", ")}`,
    );
  }

  if (env.JWT_SECRET.trim().length < 16) {
    throw new Error("JWT_SECRET must be at least 16 characters long.");
  }

  if (env.FRONTEND_URL) {
    env.FRONTEND_URL.split(",")
      .map((origin) => origin.trim())
      .filter(Boolean)
      .forEach((origin) => {
        try {
          const parsed = new URL(origin);
          if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
            throw new Error("must use http or https");
          }
        } catch {
          throw new Error(`Invalid FRONTEND_URL origin: ${origin}`);
        }
      });
  }

  return true;
}

export function isProduction(env = process.env) {
  return env.NODE_ENV === "production";
}
