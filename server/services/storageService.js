/**
 * QueueBook — Storage abstraction for uploaded images.
 *
 * Drivers (STORAGE_DRIVER env):
 *   local (default) — files under <server>/uploads, served at /uploads.
 *                     Fine for dev/single-instance; NOT durable on hosts
 *                     with ephemeral disks.
 *   s3              — any S3-compatible object storage (AWS S3, Cloudflare
 *                     R2, MinIO...). Implemented with SigV4-signed fetch so
 *                     no SDK dependency is needed. Owner id is stored as
 *                     object metadata and checked on delete, preserving
 *                     the Phase 0 ownership semantics.
 *
 * S3 env: S3_BUCKET, S3_REGION, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY,
 *         S3_PUBLIC_BASE_URL (public/CDN base, no trailing slash),
 *         S3_ENDPOINT (optional, for R2/MinIO; default AWS).
 *
 * Public contract:
 *   saveUpload(file, ownerId) -> { url, filename }
 *   deleteUpload(urlOrFilename, requester) — uploader or admin only.
 */

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { storageDriver } = require('../config/env');

const UPLOADS_DIR = path.resolve(__dirname, '..', process.env.UPLOADS_DIR || 'uploads');
const PUBLIC_UPLOADS_PATH = process.env.PUBLIC_UPLOADS_URL || '/uploads';

// Phase 0: the stored extension comes from the validated MIME type, never
// from the client-supplied filename (stored-XSS via forged MIME + .html name).
const EXT_BY_MIME = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/heic': '.heic',
  'image/heif': '.heif',
};

function ensureUploadsDir() {
  if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

// Ownership metadata for the local driver lives in a sidecar JSON next to
// the uploads so delete can be restricted to the uploader (or an admin).
const OWNERS_FILE = () => path.join(UPLOADS_DIR, '.owners.json');

function readOwners() {
  try { return JSON.parse(fs.readFileSync(OWNERS_FILE(), 'utf8')); } catch { return {}; }
}
function writeOwners(owners) {
  ensureUploadsDir();
  fs.writeFileSync(OWNERS_FILE(), JSON.stringify(owners));
}

function newFilename(mimetype) {
  const ext = EXT_BY_MIME[mimetype];
  if (!ext) throw new Error('Unsupported file type. Please upload a JPG, PNG, WEBP or GIF image.');
  return `${Date.now()}-${crypto.randomBytes(12).toString('hex')}${ext}`;
}

async function fileBuffer(file) {
  if (Buffer.isBuffer(file.buffer)) return file.buffer;
  if (file.stream) {
    const chunks = [];
    for await (const chunk of file.stream) chunks.push(chunk);
    return Buffer.concat(chunks);
  }
  throw new Error('Unsupported upload payload');
}

function assertCanDelete(ownerId, requester) {
  const isAdmin = requester?.role === 'admin';
  if (!isAdmin && (!ownerId || String(ownerId) !== String(requester?._id))) {
    const err = new Error('Not authorized to delete this image');
    err.statusCode = 403;
    throw err;
  }
}

/* ---------------- local driver ---------------- */

async function saveLocal(file, ownerId) {
  ensureUploadsDir();
  const filename = newFilename(file.mimetype);
  const fullPath = path.join(UPLOADS_DIR, filename);
  fs.writeFileSync(fullPath, await fileBuffer(file));
  if (ownerId) {
    const owners = readOwners();
    owners[filename] = String(ownerId);
    writeOwners(owners);
  }
  return { url: `${PUBLIC_UPLOADS_PATH}/${filename}`, filename, path: fullPath };
}

async function deleteLocal(filename, requester) {
  const owners = readOwners();
  assertCanDelete(owners[filename], requester);
  const fullPath = path.join(UPLOADS_DIR, filename);
  if (fs.existsSync(fullPath) && fullPath.startsWith(UPLOADS_DIR)) fs.unlinkSync(fullPath);
  if (owners[filename]) { delete owners[filename]; writeOwners(owners); }
}

/* ---------------- S3-compatible driver (SigV4, no SDK) ---------------- */

let fetchImpl = (...args) => fetch(...args);
function _setFetchForTests(fn) { fetchImpl = fn; }

function s3Config(env = process.env) {
  const endpoint = (env.S3_ENDPOINT || `https://s3.${env.S3_REGION}.amazonaws.com`).replace(/\/$/, '');
  return {
    bucket: env.S3_BUCKET,
    region: env.S3_REGION,
    accessKey: env.S3_ACCESS_KEY_ID,
    secretKey: env.S3_SECRET_ACCESS_KEY,
    publicBase: String(env.S3_PUBLIC_BASE_URL || '').replace(/\/$/, ''),
    endpoint,
  };
}

function sha256Hex(data) { return crypto.createHash('sha256').update(data).digest('hex'); }
function hmac(key, data) { return crypto.createHmac('sha256', key).update(data).digest(); }

/** Build SigV4 headers for an S3 request. Exported for tests. */
function signS3Request({ method, url, headers = {}, body = Buffer.alloc(0), config, now = new Date() }) {
  const u = new URL(url);
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = sha256Hex(body);
  const all = {
    host: u.host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
    ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)])),
  };
  const signedHeaders = Object.keys(all).sort().join(';');
  const canonicalHeaders = Object.keys(all).sort().map((k) => `${k}:${all[k].trim()}\n`).join('');
  const canonicalRequest = [method, u.pathname, u.search.replace(/^\?/, ''), canonicalHeaders, signedHeaders, payloadHash].join('\n');
  const scope = `${dateStamp}/${config.region}/s3/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n');
  const kDate = hmac(`AWS4${config.secretKey}`, dateStamp);
  const kRegion = hmac(kDate, config.region);
  const kService = hmac(kRegion, 's3');
  const kSigning = hmac(kService, 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex');
  return {
    ...all,
    Authorization: `AWS4-HMAC-SHA256 Credential=${config.accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}

function s3ObjectUrl(config, filename) {
  return `${config.endpoint}/${config.bucket}/uploads/${filename}`;
}

async function saveS3(file, ownerId) {
  const config = s3Config();
  const filename = newFilename(file.mimetype);
  const body = await fileBuffer(file);
  const url = s3ObjectUrl(config, filename);
  const headers = signS3Request({
    method: 'PUT', url, body, config,
    headers: {
      'content-type': file.mimetype,
      ...(ownerId ? { 'x-amz-meta-owner-id': String(ownerId) } : {}),
    },
  });
  const res = await fetchImpl(url, { method: 'PUT', headers, body });
  if (!res.ok) throw new Error(`Object storage upload failed (${res.status})`);
  return { url: `${config.publicBase}/uploads/${filename}`, filename };
}

async function deleteS3(filename, requester) {
  const config = s3Config();
  const url = s3ObjectUrl(config, filename);
  const headRes = await fetchImpl(url, {
    method: 'HEAD',
    headers: signS3Request({ method: 'HEAD', url, config }),
  });
  if (headRes.status === 404) { assertCanDelete(null, requester); return; }
  if (!headRes.ok) throw new Error(`Object storage lookup failed (${headRes.status})`);
  const ownerId = headRes.headers.get('x-amz-meta-owner-id');
  assertCanDelete(ownerId, requester);
  const res = await fetchImpl(url, {
    method: 'DELETE',
    headers: signS3Request({ method: 'DELETE', url, config }),
  });
  if (!res.ok && res.status !== 404) throw new Error(`Object storage delete failed (${res.status})`);
}

/* ---------------- dispatch ---------------- */

async function saveUpload(file, ownerId) {
  const driver = storageDriver();
  if (driver === 's3') return saveS3(file, ownerId);
  if (driver === 'local') return saveLocal(file, ownerId);
  throw new Error(`Unknown STORAGE_DRIVER "${driver}" (expected "local" or "s3")`);
}

async function deleteUpload(urlOrFilename, requester) {
  const value = String(urlOrFilename || '');
  const filename = path.basename(value.split('?')[0].split('/').pop() || '');
  if (!filename || filename === '.owners.json') {
    const err = new Error('Invalid file');
    err.statusCode = 400;
    throw err;
  }
  const driver = storageDriver();
  if (driver === 's3') return deleteS3(filename, requester);
  if (driver === 'local') return deleteLocal(filename, requester);
  throw new Error(`Unknown STORAGE_DRIVER "${driver}" (expected "local" or "s3")`);
}

module.exports = {
  saveUpload, deleteUpload, UPLOADS_DIR, PUBLIC_UPLOADS_PATH,
  _internals: { signS3Request, s3Config, _setFetchForTests },
};
