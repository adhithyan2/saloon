/**
 * Phase 7: restore a backup archive created by scripts/backup.js.
 *
 * Usage:
 *   node scripts/restore.js --archive=backups/queuebook-<ts>.archive.gz --dry-run
 *   node scripts/restore.js --archive=... --confirm-restore [--drop]
 *
 * Guards:
 *   - Refuses to do anything without --confirm-restore (or --dry-run).
 *   - Refuses in production without --allow-production.
 *   - --drop (drop collections before restore) is opt-in, never default.
 *   - The connection URI (MONGODB_URI) is NEVER printed.
 * Always restore into a scratch/staging DB first and verify counts
 * before pointing production at it (see DEPLOYMENT.md restore drill).
 */
require('dotenv').config();
const fs = require('fs');
const { spawnSync } = require('child_process');

function parseRestoreArgs(argv = []) {
  const get = (name) => {
    const hit = argv.find((a) => a.startsWith(`--${name}=`));
    return hit ? hit.slice(name.length + 3) : null;
  };
  return {
    archive: get('archive'),
    dryRun: argv.includes('--dry-run'),
    confirm: argv.includes('--confirm-restore'),
    drop: argv.includes('--drop'),
    allowProduction: argv.includes('--allow-production'),
  };
}

/** Returns a refusal reason, or null when the restore may proceed. */
function restoreRefusal(args, env = process.env) {
  if (!args.archive) return 'Missing --archive=<path to .archive.gz>';
  if (!args.dryRun && !args.confirm) return 'Refusing: pass --confirm-restore to actually restore (or --dry-run to preview).';
  if (env.NODE_ENV === 'production' && !args.dryRun && !args.allowProduction) {
    return 'Refusing to restore in production without --allow-production.';
  }
  if (!env.MONGODB_URI) return 'MONGODB_URI not set.';
  return null;
}

function main() {
  if (process.argv.includes('--help')) {
    console.log('Usage: node scripts/restore.js --archive=<file> (--dry-run | --confirm-restore [--drop] [--allow-production])');
    return;
  }
  const args = parseRestoreArgs(process.argv.slice(2));
  const refusal = restoreRefusal(args);
  if (refusal) {
    console.error(`[restore] ${refusal}`);
    process.exit(1);
  }
  if (!fs.existsSync(args.archive)) {
    console.error(`[restore] Archive not found: ${args.archive}`);
    process.exit(1);
  }
  console.log(`[restore] archive: ${args.archive}${args.drop ? ' (with --drop)' : ''}`);
  if (args.dryRun) {
    console.log('[restore] dry run — mongorestore would run with --archive --gzip (URI redacted). Nothing restored.');
    return;
  }
  const cmd = [`--uri=${process.env.MONGODB_URI}`, `--archive=${args.archive}`, '--gzip'];
  if (args.drop) cmd.push('--drop');
  const result = spawnSync('mongorestore', cmd, { stdio: ['ignore', 'inherit', 'inherit'] });
  if (result.error?.code === 'ENOENT') {
    console.error('[restore] mongorestore not found. Install MongoDB Database Tools.');
    process.exit(1);
  }
  if (result.status !== 0) {
    console.error(`[restore] mongorestore failed (exit ${result.status}).`);
    process.exit(result.status || 1);
  }
  console.log('[restore] done. Verify counts, token uniqueness and bill numbering before serving traffic.');
}

if (require.main === module) main();
module.exports = { parseRestoreArgs, restoreRefusal };
