# QueueBook — Salon Deployment Runbook (Phase 7)

Status key: ✅ done in code · 🗄 needs real MongoDB · 👤 needs client details · 🧑‍💻 needs user/Velagentra decision.

## 1. Architecture (production shape)

One Node process serves the API, Socket.IO, and the built React client
(`client/dist`) same-origin. MongoDB (Atlas recommended). Uploads on
S3-compatible object storage. Single instance is assumed (Socket.IO,
rate limiter, reminder/auto-no-show timers are in-memory) — fine for
one salon; revisit before multi-branch/scale.

## 2. Go-live sequence (in order)

1. 🧑‍💻 **Push** `salon/phase-0…7` branches to GitHub and open a PR.
   Note: `.github/workflows/ci.yml` may need the GitHub App's
   *workflows* permission — if the push is rejected, grant that one
   permission and retry (don't re-select repositories).
   Confirm CI is green (server tests + client build + salon-mode build).
2. 🧑‍💻 **Hosting + domain decision**: pick host (any Node host with
   persistent process + WebSocket support), domain, who owns/pays for
   Atlas/Twilio/domain accounts. Point DNS, enable HTTPS (host-managed
   cert). Set `CLIENT_URL=https://<domain>` (exact origin, comma-separate
   www + apex if both used).
3. 🗄 **MongoDB Atlas**: create cluster + DB user (least privilege),
   network access restricted to the host, enable automated backups
   (or schedule `scripts/backup.js` + off-host copy). Set `MONGODB_URI`.
4. 🗄 **Existing-data prep (only if live QueueBook data exists)** —
   during salon closed hours, after a backup:
   - `node scripts/cleanup-duplicate-tokens.js` (dry-run), then
     `--apply` if duplicates exist — the unique token index
     `{business, queueDate, tokenNumber}` cannot build until clean.
   - Drop the legacy Review index if present:
     `db.reviews.dropIndex({ business: 1, user: 1 })`
     (repeat-visit reviews need the new `visitKey` partial index).
   - `node scripts/migrate-phase1.js` (dry-run) → `--apply`
     (backs up originals; `--rollback <runId>` to undo).
   - Reconcile any historical "already paid" claims manually —
     pre-Phase-0 advance payments were never persisted.
   Fresh start for the salon? Skip this step entirely.
5. 👤 **Salon setup**: owner registers, creates the business profile
   (real name, hours, UPI ID/QR, tax %, invoice/token prefixes,
   queue merge policy), adds real services/prices and barbers with
   schedules/breaks/holidays, creates barber logins, enters **opening
   stock** for products. Delete placeholder/demo data:
   `node scripts/cleanup-demo-data.js` (dry-run) →
   `--apply --allow-production`.
6. 🧑‍💻 **Admin account**: `node scripts/createAdmin.js` with a strong
   password via env, then unset the env vars. If the old hardcoded
   admin account was ever created in production, **rotate its
   password now** (it existed in git history).
7. **Environment**: set everything in `server/.env.example` /
   `client/.env.example`. Production boot fails fast if
   `MONGODB_URI`/`JWT_SECRET` (≥32 chars)/`CLIENT_URL` are missing,
   `CLIENT_URL=*`, or S3 config is incomplete. Set
   `SALON_MODE=true`, `VITE_SALON_MODE=true`,
   `VITE_SALON_NAME=<real salon name>`, `TZ=Asia/Kolkata`,
   persistent VAPID keys, `STORAGE_DRIVER=s3` + S3 vars.
8. **Deploy**: build client (`cd client && npm ci && npm run build`
   with salon env), install server (`cd server && npm ci`), start
   `node server.js` behind HTTPS. Verify `/api/health` returns
   `status:"ok", db:"connected"` (503 = DB down).
9. 🗄 **Restore drill (before launch, not during an incident)**:
   `node scripts/backup.js` → restore into a scratch DB with
   `node scripts/restore.js --archive=<file> --confirm-restore`
   (point `MONGODB_URI` at scratch) → verify counts, token
   uniqueness, bill numbering. Record the date it was last tested.
10. **Smoke test** (§13.2 regression): register/login
    (customer/owner/barber/admin) → service/staff CRUD → book →
    pay advance → owner verifies → check-in → token → call-next →
    start → complete → bill → cash/UPI → walk-in → skip/no-show →
    cancel/reschedule → notifications → reports match → public
    page + QR scan → invoice print → ₹1 real UPI payment to the
    salon QR.

## 3. Backups

- Preferred: Atlas automated backups (point-in-time restore).
- Or schedule `node scripts/backup.js` daily (timestamped archive,
  refuses overwrite, URI never printed) and copy archives off-host
  with retention (e.g. 7 daily / 4 weekly). Test restore monthly.
- Backup immediately before every migration/deploy that touches data.

## 4. Monitoring & logging

- Structured JSON request logs (method/path/status/ms; query strings,
  bodies, headers never logged; phone numbers masked; OTP bodies
  redacted). Ship host logs somewhere searchable.
- Uptime: free monitor (e.g. UptimeRobot/Better Stack free tier)
  pinging `GET /api/health` every 1–5 min, alert on non-200
  (503 when DB is disconnected in production).
- Alert on repeated 5xx in logs. No paid signup is required for v1.

## 5. Security notes

- Helmet headers on; CSP disabled for the existing SPA (tighten after
  launch with a tested policy). CORS is an explicit allowlist.
- Rate limits on login/register/OTP (in-memory, single instance).
- Uploads: MIME-validated, extension from MIME, 5 MB cap,
  owner/admin-only delete (local sidecar or S3 object metadata).
- Dependency audit runs in CI (`npm audit --audit-level=high`,
  currently non-blocking — make it blocking after the first green
  baseline). It could not be run in the build environment
  (registry policy blocked the audit endpoint), so the first CI run
  is the first real audit result.
- Secrets only in host env vars; rotate JWT/Twilio/S3 keys if leaked.
  Customer/staff phone numbers and payment references need a
  retention/access policy agreed with the salon.

## 6. Payment gateway decision (documented, not integrated)

Current: **manual UPI** — customer pays the salon's UPI ID/QR,
submits the transaction reference, owner verifies; advance adjusts
into the bill. Zero fees, zero KYC, works today; verification is
manual and refunds are recorded, not automated.

Options when volume justifies it:
- **Razorpay / Cashfree / PayU**: UPI + cards, webhook-confirmed
  payments (no manual verify), automated refunds; needs business
  KYC, ~2% fees (UPI often lower/zero per current pricing — verify
  at signup), webhook + reconciliation work (~1 phase).
- Recommendation: launch on manual UPI, measure advance volume and
  verification pain for a month, then decide. Do not sign up or
  integrate without the salon owner's KYC documents and approval.

## 7. Rollback

- App is stateless: redeploy the previous build. Additive schema
  fields are ignored by old code.
- Exceptions: token issuance (old code reintroduces duplicates —
  rollback same-day, before tokens issue) and invoice numbering
  (counter only moves forward; never reuse numbers).
- Data rollback: restore the pre-migration backup (§3) or
  `migrate-phase1.js --rollback <runId>`.

## 8. Launch checklist (§13.3) status

| Item | Status |
|---|---|
| Production secrets set + rotated, script defaults removed | ✅ code · 🧑‍💻 set/rotate at deploy |
| CI: tests + client build (+ salon-mode build) | ✅ workflow · 🧑‍💻 first green run after push |
| Dependency audit | ✅ in CI · 🧑‍💻 first result on GitHub (blocked locally) |
| Duplicate-token cleanup before unique index | ✅ script · 🗄 run on real data if any |
| Legacy Review index dropped | 🗄 if present in prod DB |
| Phase 1 migration dry-run/apply/rollback | ✅ script · 🗄 on DB copy first |
| Uploads on durable storage | ✅ S3 driver · 🧑‍💻 bucket + env |
| Backups scheduled + restore drill | ✅ scripts · 🗄 drill on scratch DB |
| Monitoring/alerts on health + errors | ✅ endpoint/logs · 🧑‍💻 free monitor signup |
| Admin created securely, old password rotated | ✅ script · 🧑‍💻 at deploy |
| Demo/placeholder data absent | ✅ cleanup script (dry-run) · 👤 real data entered |
| Salon profile/services/barbers/hours verified | 👤 with owner |
| Staff (barber) logins issued | 👤 owner creates in Profile → Staff |
| Opening stock entered | 👤 |
| UPI QR tested with real ₹1 payment | 👤 |
| Invoice print tested | 👤 on salon printer |
| Twilio/WhatsApp sender live + test message | 🧑‍💻 optional; console fallback otherwise |
| VAPID keys persisted | 🧑‍💻 generate + set env |
| Domain/SSL/hosting chosen and paid | 🧑‍💻 |
| Payment gateway | ✅ decision documented: manual UPI v1 |
| Real-MongoDB verification of atomic ops | 🗄 staging smoke test (§2.10) |
| Simultaneous same-slot booking race | ⚠️ known: sequential blocked; true-concurrent needs transactions if volume grows |
