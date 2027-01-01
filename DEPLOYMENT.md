# Men's Salon — Deployment Runbook (standalone app)

Status key: ✅ done in code · 🗄 needs real MongoDB · 👤 needs client details · 🧑‍💻 needs user/Velagentra decision.

## 1. Architecture (production shape)

One Node process serves the API, Socket.IO, and the built React client
(`client/dist`) same-origin. MongoDB (Atlas recommended). Uploads on
S3-compatible object storage. Single instance is assumed (Socket.IO,
rate limiter, reminder/auto-no-show timers are in-memory) — fine for
one salon; revisit before multi-branch/scale.

## 2. Go-live sequence (in order)

1. 🧑‍💻 **Push** to GitHub and confirm CI is green (server tests +
   client build). Note: `.github/workflows/ci.yml` may need the GitHub
   App's *workflows* permission — if the push is rejected, grant that
   one permission and retry (don't re-select repositories).
2. 🧑‍💻 **Hosting + domain decision**: pick host (any Node host with
   persistent process + WebSocket support), domain, who owns/pays for
   Atlas/Twilio/domain accounts. Point DNS, enable HTTPS (host-managed
   cert). Set `CLIENT_URL=https://<domain>` (exact origin, comma-separate
   www + apex if both used).
3. 🗄 **MongoDB Atlas**: create cluster + DB user (least privilege),
   network access restricted to the host, enable automated backups
   (or schedule `scripts/backup.js` + off-host copy). Set `MONGODB_URI`.
4. 👤 **Salon setup** (one command, idempotent, active immediately —
   no approval step):
   `OWNER_EMAIL=… OWNER_PASSWORD=… SALON_NAME='<real name>' npm run setup -- --allow-production`
   Then unset `OWNER_PASSWORD`. Sign in as owner and replace the
   placeholder services/barbers with the real ones: salon name, hours,
   UPI ID/QR, tax %, invoice/token prefixes, queue merge policy,
   service prices, barber schedules/breaks/holidays, barber logins,
   **opening stock** for products.
5. **Environment**: set everything in `server/.env.example` /
   `client/.env.example`. Production boot fails fast if
   `MONGODB_URI`/`JWT_SECRET` (≥32 chars)/`CLIENT_URL` are missing,
   `CLIENT_URL=*`, or S3 config is incomplete. Set
   `SALON_NAME` + `VITE_SALON_NAME` to the real salon name,
   `TZ=Asia/Kolkata`, persistent VAPID keys, `STORAGE_DRIVER=s3` + S3 vars.
6. **Deploy**: build client (`cd client && npm ci && npm run build`),
   install server (`cd server && npm ci`), start `node server.js`
   behind HTTPS. Verify `/api/health` returns
   `status:"ok", db:"connected"` (503 = DB down) and `GET /api/salon`
   returns the salon (503 `SALON_NOT_SETUP` = setup not run yet).
7. 🗄 **Restore drill (before launch, not during an incident)**:
   `node scripts/backup.js` → restore into a scratch DB with
   `node scripts/restore.js --archive=<file> --confirm-restore`
   (point `MONGODB_URI` at scratch) → verify counts, token
   uniqueness, bill numbering. Record the date it was last tested.
8. **Smoke test**: owner login → service/barber CRUD → customer
   register → book (no salon selection) → pay advance → owner verifies
   → check-in → token → call-next → start → complete → bill → cash/UPI
   → walk-in → skip/no-show → cancel/reschedule → notifications →
   reports match → public salon page + QR scan → invoice print →
   ₹1 real UPI payment to the salon QR.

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
  owner/uploader-only delete (local sidecar or S3 object metadata).
- Dependency audit runs in CI (`npm audit --audit-level=high`,
  currently non-blocking — make it blocking after the first green
  baseline).
- Secrets only in host env vars; rotate JWT/Twilio/S3 keys if leaked.
  Customer/staff phone numbers and payment references need a
  retention/access policy agreed with the salon.
- There is no platform admin account and no business approval flow:
  the owner account exists only via the setup script, barber accounts
  only via the owner, customers self-register.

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
- Exceptions: token issuance and invoice numbering (counter only
  moves forward; never reuse numbers).
- Data rollback: restore the pre-deploy backup (§3).

## 8. Launch checklist status

| Item | Status |
|---|---|
| Production secrets set + rotated, script defaults removed | ✅ code · 🧑‍💻 set/rotate at deploy |
| CI: tests + client build | ✅ workflow · 🧑‍💻 green run after push |
| Dependency audit | ✅ in CI · 🧑‍💻 review result on GitHub |
| Uploads on durable storage | ✅ S3 driver · 🧑‍💻 bucket + env |
| Backups scheduled + restore drill | ✅ scripts · 🗄 drill on scratch DB |
| Monitoring/alerts on health + errors | ✅ endpoint/logs · 🧑‍💻 free monitor signup |
| Owner created via setup script, placeholders replaced | ✅ script · 👤 real data entered |
| Salon profile/services/barbers/hours verified | 👤 with owner |
| Barber logins issued | 👤 owner creates in Profile → Staff |
| Opening stock entered | 👤 |
| UPI QR tested with real ₹1 payment | 👤 |
| Invoice print tested | 👤 on salon printer |
| Twilio/WhatsApp sender live + test message | 🧑‍💻 optional; console fallback otherwise |
| VAPID keys persisted | 🧑‍💻 generate + set env |
| Domain/SSL/hosting chosen and paid | 🧑‍💻 |
| Payment gateway | ✅ decision documented: manual UPI v1 |
| Real-MongoDB verification of atomic ops | 🗄 staging smoke test (§2.8) |
| Simultaneous same-slot booking race | ⚠️ known: sequential blocked; true-concurrent needs transactions if volume grows |
