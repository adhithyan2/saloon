# Men's Salon — standalone salon management app

A single-salon web app for one men's salon: customers book a service with
a barber, check in for a queue token, and pay (including advance UPI);
the owner runs the live queue, billing, customers, reports, expenses and
inventory; barbers see their own day and performance.

This is a standalone app for one salon — there is no marketplace, no
business listing/search, and no multi-business admin. The salon name is
configurable (`SALON_NAME` / `VITE_SALON_NAME`); the placeholder default
is "Men's Salon" until the client's real name is set.

> History: the codebase was derived from an earlier queue-booking
> project and transformed into this standalone salon app (Phases 0–7
> salon logic + standalone strip). The mobile (Expo) app was removed —
> this is a web app. Git history is the archive of removed code.

## Roles & login

| Role | How the account is created | Lands on |
|---|---|---|
| Owner | Setup script only (`npm run setup`, env email/password) | `/owner/dashboard` |
| Barber (staff) | Created by the owner (Profile → Staff) | `/staff/day` |
| Customer | Self-registers at `/register` | `/customer/dashboard` |

Everyone signs in at `/login`. Public registration always creates a
customer — owner/barber accounts cannot self-register.

## What it does

- **Customer**: salon home page (services, barbers, hours, reviews, live
  queue), book service → barber → slot (double-booking prevented),
  advance UPI payment with owner verification, check-in token + live
  queue position, reschedule/cancel, review once per visit.
- **Owner**: live unified queue (appointments + walk-ins, three merge
  policies), call-next/start/complete, billing with split/partial
  payments, advance adjustment, refunds, day-end reconciliation,
  customer directory with visit/spend history, sales reports, expenses
  + monthly P&L (CSV), barber performance/commission, inventory with
  stock ledger and low-stock alerts, review replies, salon profile /
  services / barbers / hours / UPI settings.
- **Barber**: own day view (appointments + queue), own bills, own
  performance. Schedules, breaks and holidays are enforced on booking.

Money is stored in integer paise in the billing layer. Queue tokens are
issued atomically at check-in/join. See `DEPLOYMENT.md` for launch.

## Run locally

Prerequisites: Node 20+ (CI uses 24), MongoDB (local or Atlas).

```bash
# 1. Server
cd server
cp .env.example .env        # set MONGODB_URI, JWT_SECRET, CLIENT_URL
npm ci
OWNER_EMAIL=owner@example.com OWNER_PASSWORD='<choose-a-strong-one>' npm run setup
npm run dev                  # API on http://localhost:5000

# 2. Client (another terminal)
cd client
cp .env.example .env
npm ci
npm run dev                  # http://localhost:3000
```

`npm run setup` is idempotent: it creates the owner account (password
from env, never printed; existing owner's password is not reset) and
the single salon profile with placeholder services (Haircut / Beard
Trim / Haircut + Beard, price ₹0) and placeholder barbers (Barber 1/2),
active immediately. Re-running tops up missing placeholders only.
In production it requires `--allow-production`.

Then: sign in as owner → set real salon name/hours/UPI, service prices,
barber names/schedules, create barber logins → register a customer →
book → check in → complete → bill → reports.

## Test & build

```bash
cd server && npm test        # in-process suite, no database needed
cd client && npm run build   # production build
```

## API shape (high level)

- `GET /api/salon` — public profile of the one salon (services,
  barbers, hours, rating, live queue count; owner/UPI/settings redacted)
- `GET /api/salon/reviews`, `GET /api/salon/slots` (auth),
  `GET /api/salon/verify/:queueId`
- `/api/auth/*` — register (customer only), login, profile, OTP
- `/api/appointments/*`, `/api/queue/*`, `/api/payments/*` — booking,
  check-in/token, advance payments; the salon is resolved server-side,
  clients never send a business/salon id
- `/api/owner/*` — owner queue/billing/customers/reports/inventory/
  profile (owner role; barber-scoped endpoints under `/api/staff/*`)
- `/api/customer/*` — dashboard, profile, reviews
- `GET /api/health` — status + DB state

If setup has not run yet, salon-dependent endpoints return
`503 { code: "SALON_NOT_SETUP" }` instead of crashing.

## Internal naming

The Mongoose model for the salon document is still called `Business`
(and documents reference it via a `business` ObjectId) to avoid a risky
data-model rename. Everything user-visible and every API route uses
salon/owner naming. Roles are `customer` / `owner` / `staff`.

## Environment

See `server/.env.example` and `client/.env.example`. Production boot
fails fast without `MONGODB_URI`, a ≥32-char `JWT_SECRET`, and an
explicit `CLIENT_URL` allowlist. Never commit a filled `.env`.
