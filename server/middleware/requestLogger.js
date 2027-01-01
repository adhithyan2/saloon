/**
 * Phase 7: structured JSON request logging.
 * Logs method, path (query string stripped — it can carry tokens/phones),
 * status and duration only. Never logs bodies, headers, or cookies.
 */
function requestLogger(req, res, next) {
  const start = process.hrtime.bigint();
  res.on('finish', () => {
    const path = String(req.originalUrl || req.url || '').split('?')[0];
    if (path === '/api/health') return; // uptime pings would flood logs
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    console.log(JSON.stringify({
      ts: new Date().toISOString(),
      level: res.statusCode >= 500 ? 'error' : 'info',
      method: req.method,
      path,
      status: res.statusCode,
      ms: Math.round(ms),
    }));
  });
  next();
}

module.exports = { requestLogger };
