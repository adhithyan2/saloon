/**
 * Phase 7: timestamped MongoDB backup via mongodump (archive + gzip).
 *
 * Usage:
 *   node scripts/backup.js            # write ./backups/queuebook-<ts>.archive.gz
 *   node scripts/backup.js --dry-run  # print the plan, write nothing
 *   BACKUP_DIR=/path node scripts/backup.js
 *
 * The connection URI is read from MONGODB_URI and is NEVER printed.
 * Refuses to overwrite an existing archive. Requires MongoDB Database
 * Tools (mongodump) on PATH — or use Atlas automated backups instead
 * (see DEPLOYMENT.md). Schedule this (cron/host scheduler) + copy
 * archives off-host; a backup on the same disk is not a backup.
 */
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

function planBackup({ env = process.env, now = new Date(), argv = [] } = {}) {
  const dir = path.resolve(env.BACKUP_DIR || path.join(__dirname, '..', 'backups'));
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  const file = path.join(dir, `queuebook-${stamp}.archive.gz`);
  return { dir, file, dryRun: argv.includes('--dry-run'), hasUri: Boolean(env.MONGODB_URI) };
}

function main() {
  if (process.argv.includes('--help')) {
    console.log('Usage: node scripts/backup.js [--dry-run]  (BACKUP_DIR, MONGODB_URI from env)');
    return;
  }
  const plan = planBackup({ argv: process.argv.slice(2) });
  if (!plan.hasUri) {
    console.error('[backup] MONGODB_URI not set. Exiting.');
    process.exit(1);
  }
  console.log(`[backup] target: ${plan.file}`);
  if (plan.dryRun) {
    console.log('[backup] dry run — mongodump would run with --archive --gzip (URI redacted). Nothing written.');
    return;
  }
  if (fs.existsSync(plan.file)) {
    console.error('[backup] Refusing to overwrite existing archive.');
    process.exit(1);
  }
  fs.mkdirSync(plan.dir, { recursive: true });
  const result = spawnSync('mongodump', [
    `--uri=${process.env.MONGODB_URI}`,
    `--archive=${plan.file}`,
    '--gzip',
  ], { stdio: ['ignore', 'inherit', 'inherit'] });
  if (result.error?.code === 'ENOENT') {
    console.error('[backup] mongodump not found. Install MongoDB Database Tools or use Atlas automated backups (DEPLOYMENT.md).');
    process.exit(1);
  }
  if (result.status !== 0) {
    console.error(`[backup] mongodump failed (exit ${result.status}).`);
    process.exit(result.status || 1);
  }
  const size = fs.statSync(plan.file).size;
  console.log(`[backup] done: ${plan.file} (${size} bytes). Copy it off-host and test a restore.`);
}

if (require.main === module) main();
module.exports = { planBackup };
