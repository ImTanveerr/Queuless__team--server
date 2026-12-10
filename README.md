# Queueless — PH Healthcare Management System

A clinic management system for booking doctors by **serial number** instead of fixed time slots. Patients book a doctor's session and get a token (e.g. serial #4). They pay online or at the clinic, and they receive digital prescriptions and invoices. Doctors run a live patient queue. Admins manage doctors, schedules, payments and patients.

The project has two apps that run side by side:

| App | Folder | Stack | Default URL |
| --- | --- | --- | --- |
| **Backend API** | `L2B6-Backend-PH-Healthcare-Management-System` (this repo) | Node.js, Express 5, TypeScript, Prisma 7, PostgreSQL | http://localhost:5000 |
| **Frontend** | `L2B6-Frontend-PH-Healthcare-Management-System` | Next.js 16 (App Router), React 19, TanStack Query/Form, Tailwind, shadcn/ui | http://localhost:3000 |

---

## Contents

1. [Features](#features)
2. [Architecture](#architecture)
3. [Prerequisites](#prerequisites)
4. [First-time setup](#first-time-setup)
5. [Environment variables](#environment-variables)
6. [Using the app for the first time](#using-the-app-for-the-first-time)
7. [Scripts](#scripts)
8. [Project structure](#project-structure)
9. [API overview](#api-overview)
10. [Background jobs](#background-jobs)
11. [Troubleshooting](#troubleshooting)

---

## Features

### Roles

| Role | What they can do |
| --- | --- |
| **Patient** | Register (email + OTP, or Google), book appointments, pay online (Stripe) or at the clinic, track their serial, view prescriptions and invoices, see prescribed diagnostic tests with prices and pay for them online, keep health records and medical reports, review doctors. |
| **Doctor** | Set weekly availability, see the live patient queue, write prescriptions (medicines with morning/noon/night dosing and before/after-meal timing, tests picked from the clinic's test catalog, advice, follow-up), read patients' health records and reports. |
| **Admin** | Manage doctors, admins, specialties, schedules, appointments, patients, prescriptions and reviews. Manage the diagnostic test catalog (names, prices, preparation) and see test orders. Monitor payments: Stripe sync, record cash, refund, resend invoice. |
| **Super admin** | Top-level administrator with full access. One is created automatically on first start from `SUPER_ADMIN_EMAIL` / `SUPER_ADMIN_PASSWORD`. |

### Highlights

- **Serial-number booking.** Doctors publish weekly sessions, patients get a numbered token, and the expected time is estimated from the serial.
- **Payments.** Stripe Checkout, either pay-now or pay-later. Admins can record cash payments, sync with Stripe and issue refunds.
- **Live queue.** Each doctor has a public waiting-room screen with the serial being seen and who's next, updated live (Server-Sent Events). Patients see "now serving · 2 ahead of you" on today's appointments, and get an "almost your turn" alert in the app and, if texting is set up, by SMS or WhatsApp.
- **Diagnostic tests.** Admins keep a catalog of lab tests and scans with prices. Doctors search or browse it when prescribing. Patients see each test's price and the total, and pay through Stripe Checkout. A test's price is saved when it's prescribed. Paid tests can't be changed, and if the doctor edits unpaid tests, the total updates.
- **PDF documents.** Invoices (paid, unpaid or refunded stamp, amount in words) and prescriptions (dosing chart, allergy alert) are generated with PDFKit. They're stored on Cloudinary and opened in the browser through short-lived signed links.
- **Emails.** Welcome email with a temporary password for staff accounts, verification and password-reset codes, booking confirmation, cancellation, invoice, prescription and refund.
- **Notifications.** In-app notifications plus reminders, e.g. "your serial is coming up" and "your session starts soon".
- **Health records.** Patients keep their health profile and upload medical reports (PDF or image). Their doctors and admins can view them.
- **Dashboards and stats** for each role.

---

## Architecture

```
 Browser ──► Next.js frontend (:3000) ──► Express API (:5000, /api/v1) ──► PostgreSQL (Prisma)
                  │                              │
                  │ /api/invoices/:id            ├──► Cloudinary   (photos, reports, PDFs)
                  │ /api/prescriptions/:id       ├──► Stripe       (checkout + webhook at /webhook)
                  │ /api/reports/:id             ├──► SMTP / Gmail (emails, EJS templates)
                  ▼                              └──► Google OAuth (via Better Auth)
       open a stored file via a
       signed, short-lived link
```

- **Auth.** [Better Auth](https://better-auth.com) handles email + password, the email OTP plugin and Google sign-in. It's mounted at `/api/auth`. The API also issues its own JWT access and refresh tokens, which the frontend stores in cookies. The frontend's `proxy.ts` checks the access token to protect routes.
- **Accounts created by an admin** (doctors and admins) start with `needPasswordChange = true`. They must verify their email and replace the temporary password on first sign-in.
- **Times** are handled in clinic time (`Asia/Dhaka`).

---

## Prerequisites

| Tool | Version | Notes |
| --- | --- | --- |
| Node.js | 20 or newer | Developed on Node 26. |
| pnpm | 10.x | `npm i -g pnpm`. Both apps use `pnpm-lock.yaml`. |
| PostgreSQL | 14 or newer | Local Postgres, Docker, or a hosted database such as Prisma Postgres, Neon or Supabase. |
| Bun | latest | **Frontend production build only.** `pnpm build` / `pnpm start` run Next through Bun. Not needed for `pnpm dev`. |
| Stripe CLI | latest | To receive payment webhooks locally. |

You also need accounts or keys for:

- **Cloudinary.** For file storage. See the [PDF note](#pdfs-or-reports-open-with-a-401-error).
- **An SMTP mailbox.** For Gmail, turn on 2-step verification and create an **App password**.
- **Stripe.** Test-mode keys are fine.
- **Google Cloud OAuth client.** Only needed for "Sign in with Google".

---

## First-time setup

Put both repos in the same parent folder:

```
SWE lab/
├── L2B6-Backend-PH-Healthcare-Management-System/
└── L2B6-Frontend-PH-Healthcare-Management-System/
```

### 1. Backend

```bash
cd L2B6-Backend-PH-Healthcare-Management-System
pnpm install

# Create your env file, then fill in every value (see "Environment variables" below)
cp .env.example .env
```

Create the database tables and the Prisma client:

```bash
npx prisma migrate deploy   # applies every migration in prisma/migrations
npx prisma generate         # generates the client into src/generated/prisma
```

Start the API:

```bash
pnpm dev
```

On start-up the server creates the **super admin** from `SUPER_ADMIN_EMAIL` and `SUPER_ADMIN_PASSWORD` if it doesn't exist yet. You should see `Server is running on http://localhost:5000`.

> **Tip:** use `npx prisma studio` to browse the database.
> When you change files in `prisma/schema`, create a migration with `pnpm migrate --name <what-changed>`.

### 2. Stripe webhooks (for online payments)

In a second terminal:

```bash
stripe login
pnpm stripe:webhook          # = stripe listen --forward-to localhost:5000/webhook
```

The CLI prints a signing secret (`whsec_...`). Put it in `STRIPE_WEBHOOK_SECRET` in the backend `.env` and restart the backend. Keep this terminal open while testing payments.

### 3. Frontend

```bash
cd ../L2B6-Frontend-PH-Healthcare-Management-System
pnpm install
```

Create `.env.local`:

```env
# Backend API base, including /api/v1
NEXT_PUBLIC_API_BASE_URL=http://localhost:5000/api/v1

# Must be exactly the same as ACCESS_TOKEN_SECRET in the backend .env
JWT_ACCESS_SECRET=<same value as backend ACCESS_TOKEN_SECRET>
```

Start it:

```bash
pnpm dev
```

Open http://localhost:3000.

---

## Environment variables

### Backend `.env`

The server refuses to start if any **required** variable is missing.

| Variable | Required | Example / description |
| --- | :---: | --- |
| `NODE_ENV` | ✔ | `development` |
| `PORT` | ✔ | `5000` |
| `DATABASE_URL` | ✔ | `postgresql://user:password@localhost:5432/queueless` (add `?sslmode=require` for hosted databases) |
| `BETTER_AUTH_SECRET` | ✔ | Long random string, e.g. `openssl rand -base64 32` |
| `BETTER_AUTH_URL` | ✔ | `http://localhost:5000` (the backend's own URL) |
| `FRONTEND_URL` | ✔ | `http://localhost:3000`. Used for CORS, email links and redirects. |
| `ACCESS_TOKEN_SECRET` | ✔ | Long random string. **The frontend's `JWT_ACCESS_SECRET` must match it.** |
| `REFRESH_TOKEN_SECRET` | ✔ | A different long random string |
| `ACCESS_TOKEN_EXPIRES_IN` | ✔ | `1d` |
| `REFRESH_TOKEN_EXPIRES_IN` | ✔ | `7d` |
| `BETTER_AUTH_SESSION_TOKEN_EXPIRES_IN` | ✔ | `1d` |
| `BETTER_AUTH_SESSION_TOKEN_UPDATE_AGE` | ✔ | `1d` |
| `EMAIL_SENDER_SMTP_HOST` | ✔ | `smtp.gmail.com` |
| `EMAIL_SENDER_SMTP_PORT` | ✔ | `465` (SSL) |
| `EMAIL_SENDER_SMTP_USER` | ✔ | The mailbox address |
| `EMAIL_SENDER_SMTP_PASS` | ✔ | Gmail **App password**, not your normal password |
| `EMAIL_SENDER_SMTP_FROM` | ✔ | Sender shown to users, e.g. `Queueless <you@gmail.com>` |
| `GOOGLE_CLIENT_ID` | ✔ | From Google Cloud Console → Credentials → OAuth client |
| `GOOGLE_CLIENT_SECRET` | ✔ | 〃 |
| `GOOGLE_CALLBACK_URL` | ✔ | `http://localhost:5000/api/auth/callback/google`. Also add it as an authorised redirect URI in Google Cloud. |
| `CLOUDINARY_CLOUD_NAME` | ✔ | From the Cloudinary dashboard |
| `CLOUDINARY_API_KEY` | ✔ | 〃 |
| `CLOUDINARY_API_SECRET` | ✔ | 〃 |
| `STRIPE_SECRET_KEY` | ✔ | `sk_test_...` |
| `STRIPE_WEBHOOK_SECRET` | ✔ | `whsec_...` from `stripe listen` (local) or the Stripe dashboard (deployed) |
| `SUPER_ADMIN_EMAIL` | ✔ | Email of the super admin created on first start |
| `SUPER_ADMIN_PASSWORD` | ✔ | Their password. Use a strong one. |
| `CLINIC_NAME` |  | Name on PDFs and emails. Default `Queueless`. |
| `CLINIC_EMAIL` |  | Contact email on PDFs and emails. Default `support@queueless.app`. |
| `CLINIC_PHONE` |  | Printed on PDFs when set |
| `CLINIC_ADDRESS` |  | Printed on PDFs when set |
| `CLINIC_WEBSITE` |  | Printed on PDFs. Defaults to `FRONTEND_URL`'s host, and is hidden for `localhost`. |
| `SMS_PROVIDER` |  | Text messages for reminders and queue alerts: `off` (default), `log` (print them to the console instead of sending) or `twilio` |
| `SMS_CHANNEL` |  | `sms` (default) or `whatsapp` |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM` |  | Needed for `SMS_PROVIDER=twilio`. `TWILIO_FROM` is the sending number in `+E.164` form (for WhatsApp, the WhatsApp-enabled sender, without `whatsapp:`). WhatsApp messages outside a 24-hour customer window need Twilio-approved templates. |

### Frontend `.env.local`

| Variable | Description |
| --- | --- |
| `NEXT_PUBLIC_API_BASE_URL` | Backend base URL **including `/api/v1`**, e.g. `http://localhost:5000/api/v1` |
| `JWT_ACCESS_SECRET` | Same value as the backend `ACCESS_TOKEN_SECRET`. Used to read the signed-in user's role for route protection. |

> Never commit real `.env` or `.env.local` files. Keep only placeholder values in `.env.example`.

---

## Using the app for the first time

1. **Sign in as the super admin** at http://localhost:3000/login with `SUPER_ADMIN_EMAIL` and `SUPER_ADMIN_PASSWORD`.
2. **Add specialties:** Admin dashboard → Specialties (e.g. Cardiology, Medicine).
3. **Create a doctor:** Admin dashboard → Doctors → Create.
   - The doctor receives a **welcome email** with their temporary password and a verification code.
   - The doctor then:
     1. Verifies their email.
     2. Signs in with the temporary password.
     3. Sets their own password.
   - Admins are created the same way under Admins management.
4. **The doctor sets weekly availability:** Doctor dashboard → My schedules (days, session times, number of patients).
5. **Register a patient** at `/register` (or sign in with Google). Confirm the email with the 6-digit code.
6. **Book:** Patient dashboard → Book appointment. Choose a doctor and session, then pay now (Stripe test card `4242 4242 4242 4242`, any future date and CVC) or pay later.
7. **Add diagnostic tests:** Admin dashboard → Diagnostic Tests → Add test (name, price, preparation).
8. **Consult:** the doctor opens Patient queue, calls the next serial and writes a prescription, picking tests from the catalog. The patient gets it by email and under My prescriptions. The tests and their total appear under **Diagnostic Tests**, where the patient can pay with Stripe (test card `4242 4242 4242 4242`).

---

## Scripts

### Backend

| Command | What it does |
| --- | --- |
| `pnpm dev` | Start the API with auto-reload (`tsx watch`) |
| `pnpm build` | Type-check and compile to `dist/` |
| `pnpm start` | Run the compiled build (`node dist/server.js`) |
| `pnpm lint` | ESLint |
| `pnpm migrate` | `prisma migrate dev`: create and apply a migration after schema changes (development) |
| `npx prisma migrate deploy` | Apply existing migrations (first setup, CI, production) |
| `pnpm generate` | Regenerate the Prisma client |
| `pnpm studio` | Open Prisma Studio |
| `pnpm stripe:webhook` | Forward Stripe webhooks to the local API |

### Frontend

| Command | What it does |
| --- | --- |
| `pnpm dev` | Next.js dev server (Turbopack) |
| `pnpm dev:webpack` | Dev server with webpack instead |
| `pnpm build` | Production build (needs **Bun**) |
| `pnpm start` | Serve the production build (needs **Bun**) |
| `pnpm lint` | ESLint |

---

## Project structure

### Backend

```
prisma/
  schema/                 # Prisma schema, one file per area (auth, doctor, appointment, ...)
  migrations/             # SQL migrations, applied in order
src/
  server.ts               # Boot: seed super admin, start HTTP server
  app.ts                  # Express app: CORS, Better Auth, Stripe webhook, cron jobs, routes
  app/
    config/               # env loading, Cloudinary, Multer upload rules
    lib/                  # Better Auth setup (auth.ts), Prisma client
    middleware/           # checkAuth, validateRequest, upload handlers, global error handler
    module/<feature>/     # route → controller → service (+ validation, interface, utils)
    templates/            # EJS email templates
    utils/                # email sender, PDF helpers, clinic time, seed, ...
  generated/prisma/       # generated Prisma client (don't edit)
```

Modules: `auth`, `user`, `admin`, `doctor`, `patient`, `specialty`, `availability`, `appointment`, `prescription`, `diagnostic`, `payment`, `review`, `notification`, `stats`.

### Frontend

```
src/
  app/
    (commonLayout)/          # public pages: home, doctors, login, register, verify-email, ...
    (dashboardLayout)/       # role dashboards: /dashboard (patient), /doctor/dashboard, /admin/dashboard
    api/                     # route handlers that open stored files: invoices, prescriptions, reports
  components/modules/        # feature UI (Admin, Doctor, Appointments, Medical, Profile, Auth, ...)
  services/                  # API calls (server actions + axios client)
  types/  zod/  lib/  hooks/
  proxy.ts                   # route protection and role-based redirects
```

---

## API overview

All endpoints are under `http://localhost:5000/api/v1`. A Postman collection is included: `Backend-PH-Healthcare-Management-System-API.postman_collection-test.json`.

| Prefix | Purpose |
| --- | --- |
| `/auth` | Register, login, logout, refresh token, verify email, forgot/reset/change password, Google login |
| `/users` | Create doctor or admin, update own profile |
| `/admins` | Admin accounts |
| `/doctors` | Doctor directory and management |
| `/patients` | Patient profile, health data, medical reports, admin patient management |
| `/specialties` | Specialties |
| `/availability` | Doctors' weekly sessions |
| `/appointments` | Booking, queue, status changes, cancellation |
| `/prescriptions` | Create, edit, list and open prescription PDFs |
| `/queue` | Public live queue of a doctor for today (`GET /queue/:doctorId`) and its Server-Sent Events stream (`/queue/:doctorId/stream`). Serial numbers only. |
| `/diagnostics` | Test catalog (admin CRUD; doctors and patients read), patients' tests and Stripe checkout, admin test orders |
| `/payments` | Checkout, invoices, admin payment actions |
| `/reviews` | Doctor reviews |
| `/notifications` | In-app notifications |
| `/stats` | Dashboard statistics |

Other endpoints:

- `POST /webhook`: Stripe webhook (raw body).
- `/api/auth/*`: Better Auth's own endpoints, including the Google OAuth callback.

---

## Background jobs

These run inside the API process (node-cron):

| Schedule | Job |
| --- | --- |
| Every 25 min | Cancel unpaid appointments: pay-now checkouts abandoned for 30+ minutes, and any unpaid appointment whose time has passed |
| Every 5 min | Send serial reminders to patients (in the app, and by text when `SMS_PROVIDER` is set) and "session starts soon" reminders to doctors |
| Daily 03:30 | Delete read notifications older than 90 days |

---

## Troubleshooting

**`Environment variable X is required but not set`**
A backend `.env` value is missing. Compare it with the [table above](#backend-env).

**Signed in but immediately sent back to `/login`, or the dashboard shows nothing**
The frontend's `JWT_ACCESS_SECRET` doesn't match the backend's `ACCESS_TOKEN_SECRET`. Make them identical and restart the frontend.

**No emails arrive**
- For Gmail, use an **App password** and port `465`.
- Check the backend console for `Email Sending Error`.
- Look in the spam folder.

**Verification code expired**
Codes last 10 minutes. Sign in again (or use Forgot password) to get a new one.

**Payment succeeded but the appointment still shows unpaid**
The Stripe webhook isn't reaching the API. Check that `pnpm stripe:webhook` is running and that `STRIPE_WEBHOOK_SECRET` matches the secret it printed. An admin can also use **Sync with Stripe** on the payment.

**PDFs or reports open with a 401 error**
New Cloudinary accounts block PDF delivery by default. The app works around this by opening PDFs through signed links (`/api/invoices/...`, `/api/prescriptions/...`, `/api/reports/...`), so always open them through the app. To allow plain PDF links too, enable *Settings → Security → Allow delivery of PDF and ZIP files* in Cloudinary.

**Prisma: `The table ... does not exist` or client errors after pulling changes**
Run `npx prisma migrate deploy` and then `npx prisma generate`, then restart the backend.

**Port already in use**
Change `PORT` in the backend (and update `BETTER_AUTH_URL`, `GOOGLE_CALLBACK_URL` and the frontend's `NEXT_PUBLIC_API_BASE_URL` to match), or stop the other process.
