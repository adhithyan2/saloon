const { test } = require('node:test');
const assert = require('node:assert/strict');

const { corsOrigins, isOriginAllowed, productionEnvProblems, salonMode } = require('../config/env');
const storage = require('../services/storageService');
const { planBackup } = require('../scripts/backup');
const { parseRestoreArgs, restoreRefusal } = require('../scripts/restore');
const { DEMO_NAME_REGEX } = require('../scripts/cleanup-demo-data');

test('CORS: production allowlist is explicit, dev includes localhost', () => {
  const prod = { NODE_ENV: 'production', CLIENT_URL: 'https://salon.example.com/, https://www.salon.example.com' };
  assert.deepEqual(corsOrigins(prod), ['https://salon.example.com', 'https://www.salon.example.com']);
  assert.equal(isOriginAllowed('https://salon.example.com', prod), true);
  assert.equal(isOriginAllowed('https://evil.example.com', prod), false);
  assert.equal(isOriginAllowed(undefined, prod), true); // curl/mobile: no Origin
  assert.equal(isOriginAllowed('http://localhost:5173', { NODE_ENV: 'development' }), true);
});

test('production env validation fails fast on missing/weak config', () => {
  assert.deepEqual(productionEnvProblems({ NODE_ENV: 'development' }), []);
  const problems = productionEnvProblems({ NODE_ENV: 'production', CLIENT_URL: '*', JWT_SECRET: 'short' });
  assert.ok(problems.some((p) => p.includes('MONGODB_URI')));
  assert.ok(problems.some((p) => p.includes('32')));
  assert.ok(problems.some((p) => p.includes('not *')));
  const s3 = productionEnvProblems({
    NODE_ENV: 'production', MONGODB_URI: 'x', JWT_SECRET: 'x'.repeat(32),
    CLIENT_URL: 'https://a.example.com', STORAGE_DRIVER: 's3',
  });
  assert.ok(s3.some((p) => p.includes('S3_BUCKET')));
  assert.deepEqual(productionEnvProblems({
    NODE_ENV: 'production', MONGODB_URI: 'x', JWT_SECRET: 'x'.repeat(32),
    CLIENT_URL: 'https://a.example.com', STORAGE_DRIVER: 'local',
  }), []);
  assert.equal(salonMode({ SALON_MODE: 'true' }), true);
  assert.equal(salonMode({}), false);
});

test('S3 SigV4 signing produces a well-formed Authorization header', () => {
  const config = { bucket: 'b', region: 'ap-south-1', accessKey: 'AKID', secretKey: 'secret', endpoint: 'https://s3.ap-south-1.amazonaws.com', publicBase: 'https://cdn.example.com' };
  const headers = storage._internals.signS3Request({
    method: 'PUT', url: 'https://s3.ap-south-1.amazonaws.com/b/uploads/x.jpg',
    body: Buffer.from('img'), config, now: new Date('2027-01-01T00:00:00Z'),
    headers: { 'content-type': 'image/jpeg', 'x-amz-meta-owner-id': 'u1' },
  });
  assert.match(headers.Authorization, /^AWS4-HMAC-SHA256 Credential=AKID\/20270101\/ap-south-1\/s3\/aws4_request, SignedHeaders=[a-z0-9;-]+, Signature=[0-9a-f]{64}$/);
  assert.ok(headers.Authorization.includes('x-amz-meta-owner-id'));
});

test('S3 driver: save stores owner metadata, delete enforces ownership', async () => {
  const prev = { ...process.env };
  Object.assign(process.env, {
    STORAGE_DRIVER: 's3', S3_BUCKET: 'b', S3_REGION: 'ap-south-1',
    S3_ACCESS_KEY_ID: 'AKID', S3_SECRET_ACCESS_KEY: 'secret',
    S3_PUBLIC_BASE_URL: 'https://cdn.example.com',
  });
  const calls = [];
  let ownerMeta = null;
  storage._internals._setFetchForTests(async (url, opts) => {
    calls.push({ url, method: opts.method, headers: opts.headers });
    if (opts.method === 'PUT') ownerMeta = opts.headers['x-amz-meta-owner-id'];
    return {
      ok: true, status: 200,
      headers: { get: (n) => (n === 'x-amz-meta-owner-id' ? ownerMeta : null) },
    };
  });
  try {
    const saved = await storage.saveUpload({ mimetype: 'image/png', buffer: Buffer.from('x') }, 'user-1');
    assert.match(saved.url, /^https:\/\/cdn\.example\.com\/uploads\/.+\.png$/);
    await assert.rejects(
      () => storage.deleteUpload(saved.url, { _id: 'user-2', role: 'customer' }),
      (err) => err.statusCode === 403
    );
    await storage.deleteUpload(saved.url, { _id: 'user-1', role: 'customer' });
    assert.deepEqual(calls.map((c) => c.method), ['PUT', 'HEAD', 'HEAD', 'DELETE']);
  } finally {
    storage._internals._setFetchForTests((...a) => fetch(...a));
    process.env = prev;
  }
});

test('unknown storage driver is rejected, local remains the default', async () => {
  const prev = process.env.STORAGE_DRIVER;
  process.env.STORAGE_DRIVER = 'ftp';
  try {
    await assert.rejects(
      () => storage.saveUpload({ mimetype: 'image/png', buffer: Buffer.from('x') }, 'u1'),
      /Unknown STORAGE_DRIVER/
    );
  } finally {
    if (prev === undefined) delete process.env.STORAGE_DRIVER; else process.env.STORAGE_DRIVER = prev;
  }
});

test('backup plan is timestamped and restore guards refuse unsafe runs', () => {
  const plan = planBackup({ env: { MONGODB_URI: 'x', BACKUP_DIR: '/tmp/bk' }, now: new Date('2027-01-01T10:00:00Z'), argv: ['--dry-run'] });
  assert.equal(plan.dryRun, true);
  assert.match(plan.file, /queuebook-2027-01-01T10-00-00-000Z\.archive\.gz$/);

  const noConfirm = parseRestoreArgs(['--archive=/tmp/a.gz']);
  assert.match(restoreRefusal(noConfirm, { MONGODB_URI: 'x' }), /confirm-restore/);
  const prod = parseRestoreArgs(['--archive=/tmp/a.gz', '--confirm-restore']);
  assert.match(restoreRefusal(prod, { MONGODB_URI: 'x', NODE_ENV: 'production' }), /allow-production/);
  const ok = parseRestoreArgs(['--archive=/tmp/a.gz', '--confirm-restore', '--allow-production']);
  assert.equal(restoreRefusal(ok, { MONGODB_URI: 'x', NODE_ENV: 'production' }), null);
  const dry = parseRestoreArgs(['--archive=/tmp/a.gz', '--dry-run']);
  assert.equal(restoreRefusal(dry, { MONGODB_URI: 'x', NODE_ENV: 'production' }), null);
});

test('demo cleanup targets demo + placeholder businesses only', () => {
  assert.ok(DEMO_NAME_REGEX.test('QB Demo Salon'));
  assert.ok(DEMO_NAME_REGEX.test('PLACEHOLDER Mens Salon'));
  assert.ok(!DEMO_NAME_REGEX.test('Real Cuts Salon'));
});
