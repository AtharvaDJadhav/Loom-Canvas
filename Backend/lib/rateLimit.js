export function createRateLimiter({
  windowMs = 60_000,
  max = 60,
  maxKeys = 10_000,
  message = "Too many requests. Please try again shortly.",
} = {}) {
  const buckets = new Map();

  const cleanup = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of buckets.entries()) {
      if (now >= entry.resetAt) {
        buckets.delete(key);
      }
    }
  }, Math.max(windowMs, 30_000));
  cleanup.unref?.();

  return function rateLimitMiddleware(req, res, next) {
    const now = Date.now();
    const key =
      (req.ip || req.socket?.remoteAddress || "unknown").toString();
    let entry = buckets.get(key);

    if (!entry || now >= entry.resetAt) {
      if (buckets.size >= maxKeys) {
        const oldestKey = buckets.keys().next().value;
        if (oldestKey !== undefined) buckets.delete(oldestKey);
      }
      entry = { count: 1, resetAt: now + windowMs };
      buckets.set(key, entry);
      res.set("X-RateLimit-Limit", String(max));
      res.set("X-RateLimit-Remaining", String(Math.max(0, max - 1)));
      return next();
    }

    entry.count += 1;
    res.set("X-RateLimit-Limit", String(max));
    res.set("X-RateLimit-Remaining", String(Math.max(0, max - entry.count)));

    if (entry.count > max) {
      const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.set("Retry-After", String(retryAfterSec));
      return res.status(429).json({
        error: message,
        retryAfterSeconds: retryAfterSec,
      });
    }

    return next();
  };
}
