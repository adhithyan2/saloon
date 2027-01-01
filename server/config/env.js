/**
 * Phase 7: central environment parsing/validation.
 * Production fails fast on missing/weak config instead of silently
 * running wide-open (CORS) or insecure.
 */

const DEV_ORIGINS = [
  'http://localhost:3000',
  'http://localhost:3001',
  'http://localhost:4173',
  'http://localhost:5173',
];

function parseList(value) {
  return String(value || '')
    .split(',')
    .map((v) => v.trim().replace(/\/$/, ''))
    .filter(Boolean);
}

/** CORS allowlist: CLIENT_URL may be a comma-separated list of origins. */
function corsOrigins(env = process.env) {
  const configured = parseList(env.CLIENT_URL);
  if (env.NODE_ENV === 'production') return configured;
  return [...new Set([...DEV_ORIGINS, ...configured])];
}

function isOriginAllowed(origin, env = process.env) {
  if (!origin) return true; // curl / same-origin / mobile apps send no Origin
  return corsOrigins(env).includes(String(origin).replace(/\/$/, ''));
}

function salonMode(env = process.env) {
  return String(env.SALON_MODE || '').toLowerCase() === 'true';
}

function storageDriver(env = process.env) {
  return String(env.STORAGE_DRIVER || 'local').toLowerCase();
}

/** Returns a list of production config problems (empty = OK). */
function productionEnvProblems(env = process.env) {
  if (env.NODE_ENV !== 'production') return [];
  const problems = [];
  for (const name of ['MONGODB_URI', 'JWT_SECRET', 'CLIENT_URL']) {
    if (!env[name]) problems.push(`${name} is required in production`);
  }
  if (env.JWT_SECRET && env.JWT_SECRET.length < 32) {
    problems.push('JWT_SECRET must be at least 32 characters in production');
  }
  if (parseList(env.CLIENT_URL).some((o) => o === '*')) {
    problems.push('CLIENT_URL must list explicit origins in production, not *');
  }
  const driver = storageDriver(env);
  if (!['local', 's3'].includes(driver)) {
    problems.push(`STORAGE_DRIVER must be "local" or "s3" (got "${driver}")`);
  }
  if (driver === 's3') {
    for (const name of ['S3_BUCKET', 'S3_REGION', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY', 'S3_PUBLIC_BASE_URL']) {
      if (!env[name]) problems.push(`${name} is required when STORAGE_DRIVER=s3`);
    }
  }
  return problems;
}

module.exports = { corsOrigins, isOriginAllowed, salonMode, storageDriver, productionEnvProblems, parseList };
