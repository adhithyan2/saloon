const errorHandler = (err, req, res, next) => {
  // Phase 7: structured error log; stack only outside production,
  // never request bodies/headers (may carry secrets/PII).
  console.error(JSON.stringify({
    ts: new Date().toISOString(), level: 'error',
    name: err.name, message: err.message,
    ...(process.env.NODE_ENV === 'production' ? {} : { stack: err.stack }),
  }));

  if (err.name === 'ValidationError') {
    const messages = Object.values(err.errors).map((e) => e.message);
    return res.status(400).json({ message: messages.join(', ') });
  }

  if (err.code === 11000) {
    return res.status(400).json({ message: 'Duplicate field value' });
  }

  if (err.name === 'JsonWebTokenError') {
    return res.status(401).json({ message: 'Invalid token' });
  }

  if (err.name === 'CastError') {
    return res.status(400).json({ message: 'Invalid id' });
  }

  const status = err.statusCode || 500;
  res.status(status).json({
    message: status >= 500 && process.env.NODE_ENV === 'production'
      ? 'Internal server error'
      : (err.message || 'Internal server error'),
  });
};

module.exports = errorHandler;
