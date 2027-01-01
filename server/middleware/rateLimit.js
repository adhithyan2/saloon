/**
 * Minimal in-memory rate limiter (Phase 0). Single-instance only — move to a
 * shared store (Redis) before running multiple server instances.
 */
function rateLimit({ windowMs, max, message }) {
  const hits = new Map();
  return (req, res, next) => {
    const key = `${req.ip || 'unknown'}:${req.baseUrl || ''}${req.path || ''}`;
    const now = Date.now();
    const entry = hits.get(key);
    if (!entry || now - entry.start >= windowMs) {
      hits.set(key, { start: now, count: 1 });
      return next();
    }
    entry.count += 1;
    if (entry.count > max) {
      const retryAfterSec = Math.ceil((entry.start + windowMs - now) / 1000);
      res.set('Retry-After', String(retryAfterSec));
      return res.status(429).json({ message: message || 'Too many requests. Please try again later.' });
    }
    return next();
  };
}

module.exports = { rateLimit };
