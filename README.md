# AI LinkedIn Automation Agent

An AI assistant for LinkedIn outreach and content. It sends connection invites and follow-ups, drafts replies to messages and comments, and writes and schedules posts for LinkedIn and five other platforms. Everything is managed from one web app.

It has three parts:

| Part | What it is |
|---|---|
| **Web app** (`frontend/`) | The dashboard where you run campaigns, reply to people, plan posts and see results |
| **Backend and worker** (`backend/`) | The API, plus a background worker that controls a real browser signed in to LinkedIn |
| **Chrome extension** (`chrome-extension/`) | Drafts replies, comments, connection notes and posts inside LinkedIn itself |

> [!WARNING]
> LinkedIn's terms do not allow unauthorized automation, and accounts that use it can be restricted. The safety limits below lower that risk but cannot remove it. Start with small volumes.

## Contents

- [What it does](#what-it-does)
- [How to use it](#how-to-use-it)
- [Safety limits](#safety-limits)
- [Run it on your computer](#run-it-on-your-computer)
- [Configuration](#configuration)
- [Chrome extension](#chrome-extension)
- [Deploy with Docker](#deploy-with-docker)
- [How it works](#how-it-works)
- [Tests](#tests)
- [Troubleshooting](#troubleshooting)

## What it does

| Page | What you can do there |
|---|---|
| **Home** | See what to do next, what needs you today and how outreach is going |
| **Campaigns** | Upload a CSV of people, or add one person at a time, then send invites and follow-ups |
| **Inbox** | Handle messages, comments and new leads, each with an AI-drafted reply you can edit |
| **Posts** | Write posts with AI, plan them in bulk or on a calendar, and publish now or later |
| **Results** | Track invites, acceptances, replies and posts |
| **Settings** | Connect LinkedIn, describe your business to the AI, and set up automation |
| **Admin Console** | Manage users, LinkedIn accounts, campaigns, leads and system health (admins only) |

**Posting platforms:** LinkedIn, Instagram, Facebook, X, Telegram and Discord. Instagram posts always need an image or video. Video is not supported on LinkedIn yet.

**Optional background helpers:**

- **Co-Pilot** works during the hours you choose. It drafts replies, accepts incoming invitations, sends invites you approved and can publish posts on a schedule.
- **Autopilot** likes and comments on relevant posts and restarts quiet conversations. By default, its comments and messages wait in the Inbox for your approval.
- **n8n** webhooks can be used in place of the built-in automation.

## How to use it

### 1. Connect LinkedIn

Go to **Settings → LinkedIn account**, add your account and sign in inside the browser window shown there. Complete any LinkedIn security check yourself. Campaigns can run once the status shows **Connected**.

A residential proxy from your own country is optional but recommended. Use one proxy per LinkedIn account.

### 2. Tell the AI about your business

Go to **Settings → About you (AI)** and fill in your company, offer, target customers and writing style. New accounts start with sample company details, so replace them before you generate any messages.

### 3. Start a campaign

1. Go to **Campaigns → New campaign** and upload a CSV file.
2. Match your columns. Only the LinkedIn profile link is required.
3. Choose no note, your own note, or an AI note written for each person.
4. Set the daily limit, working days and working hours.
5. Optionally turn on warm-up (visit the profile and like a recent post first) and follow-up messages.
6. Start the campaign.

Example CSV:

```csv
LinkedIn URL,First Name,Last Name,Company,Job Title
https://www.linkedin.com/in/example-person,Asha,Verma,Example Ltd,Marketing Manager
```

Notes can use your columns as blanks, for example `Hi {{firstName}}, I saw your work at {{company}}.` Keep notes under 200 characters, which is the limit for free LinkedIn accounts.

Follow-ups are sent only after someone accepts, 3 days later by default. They are skipped if the person has already written to you.

### 4. Check the Inbox every day

Open a conversation, edit the AI draft if needed, and send it. The reply goes out from your LinkedIn account.

### 5. Create posts

Go to **Posts**, enter a topic, edit the draft, choose your platforms, then publish or schedule. Connect other platforms first under **Posts → Platforms**. If one says "Not available yet", an admin needs to set it up in **Admin Console → Platform apps**.

## Safety limits

Campaigns, single invites, the Co-Pilot and the lead finder all share one invite budget per LinkedIn account:

| Rule | Default |
|---|---|
| Daily invites | 15 |
| Invites in any 7 days | 100 |
| New account, first week | Up to 8 a day |
| New account, second week | Up to 12 a day |
| Fewer than 15% of recent invites accepted | Daily pace is halved |

The app also pauses by itself when:

- LinkedIn signs the account out or restricts it.
- LinkedIn does not confirm that an invite was sent. The invite is marked **Needs review** and is never resent automatically.
- Three invites in a row fail because of page or network errors.

## Run it on your computer

### You need

- Node.js 22.12 or newer
- PostgreSQL 16 and Redis 7 (the commands below start both with Docker)
- A [Gemini API key](https://aistudio.google.com/apikey) for the AI features

### 1. Start the database and Redis

```sh
docker run -d --name linkedin-postgres -p 5432:5432 \
  -e POSTGRES_USER=linkedin_agent \
  -e POSTGRES_PASSWORD=localdev \
  -e POSTGRES_DB=linkedin_agent \
  postgres:16-alpine

docker run -d --name linkedin-redis -p 6379:6379 redis:7-alpine
```

### 2. Set up the backend

```sh
cd backend
npm install
cp .env.example .env
```

Fill in these values in `backend/.env`:

```sh
PORT=5050
JWT_SECRET=            # paste the output of: openssl rand -base64 48
GEMINI_API_KEY=        # your Gemini key
DATABASE_URL=postgresql://linkedin_agent:localdev@localhost:5432/linkedin_agent
REDIS_URL=redis://127.0.0.1:6379
```

Then create the tables:

```sh
npm run db:generate
npm run db:migrate
```

### 3. Start everything

Use three terminals, each starting from the project folder:

```sh
# Terminal 1: API
cd backend && npm run dev

# Terminal 2: worker (needed for the LinkedIn browser, campaigns and messages)
cd backend && npm run worker

# Terminal 3: web app
cd frontend && npm install && npm run dev
```

Open **http://localhost:5173/linkedin/** and sign up. Passwords need at least 12 characters.

### 4. Make yourself an admin (optional)

Sign up first, then add your email to `backend/.env` in lowercase and restart the backend:

```sh
ADMIN_EMAILS=you@example.com
```

The order matters: once an email is listed there, it can no longer be used to sign up.

## Configuration

All backend settings go in `backend/.env`. Never commit this file.

| Setting | Required | Purpose |
|---|---|---|
| `PORT` | Yes | API port. Use `5050`, which the web app and extension expect |
| `JWT_SECRET` | Yes | Signs logins and encrypts saved proxy passwords and platform credentials |
| `DATABASE_URL` | Yes | PostgreSQL connection |
| `REDIS_URL` | Yes | Redis connection for the job queue |
| `GEMINI_API_KEY` | For AI | Google Gemini key |
| `ADMIN_EMAILS` | No | Comma-separated emails with admin access |
| `FRONTEND_ORIGIN` | In production | Comma-separated web addresses allowed to call the API |
| `PUBLIC_BASE_URL` | In production | Public address of the API, used for platform sign-in and media links |
| `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET` | No | LinkedIn app used to publish posts. Can also be set in the Admin Console |
| `PROXY_SERVER`, `PROXY_USERNAME`, `PROXY_PASSWORD` | No | Default proxy for the automation browser |
| `WEEKLY_INVITE_LIMIT` | No | Invites per 7 days, from 10 to 200 (default 100) |
| `MAX_CONCURRENT_BROWSERS` | No | Browsers open at once (default 5) |
| `LINKEDIN_COOKIE_IMPORT_KEY` | No | Turns on cookie import for admins. Create one with `openssl rand -base64 32` |
| `N8N_WEBHOOK_ALLOWED_HOSTS` | For n8n | Hostnames that n8n webhooks may use |

Changing `JWT_SECRET` later signs everyone out, and saved proxy passwords and platform credentials must be entered again.

The web app has one setting, `VITE_API_BASE_URL` in `frontend/.env`. It defaults to `http://localhost:5050`.

## Chrome extension

```sh
cd chrome-extension
npm install
npm run build
```

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and choose `chrome-extension/dist`.
3. Open the extension's settings and set the backend to `http://localhost:5050` if you are running it locally.
4. Sign in with the same account as the web app.

The extension only inserts drafts. You always click Send yourself. See the [extension README](chrome-extension/README.md) for details.

## Deploy with Docker

Docker Compose runs PostgreSQL, Redis, the API and the worker. The web app is built separately and served as static files.

1. Copy `.env.example` to `.env` in the project folder and set `POSTGRES_PASSWORD`. Use only letters and numbers, because it becomes part of a connection URL.
2. Create `backend/.env` as described in [Configuration](#configuration), including `PORT=5050`. Compose sets `DATABASE_URL` and `REDIS_URL` for you.
3. Start the services:

   ```sh
   docker compose up -d --build
   ```

4. Build the web app with your public API address, then serve `frontend/dist` at `/linkedin/`:

   ```sh
   cd frontend
   npm ci
   VITE_API_BASE_URL=https://your-domain.com/linkedin-api npm run build
   ```

5. Point your web server's `/linkedin-api` path, including WebSockets, to `127.0.0.1:5050`.

Before updating a server that already has data, read:

- [POSTGRES_ROLLOUT.md](POSTGRES_ROLLOUT.md): database migration, backups and monitoring
- [ADMIN_HARDENING_ROLLOUT.md](ADMIN_HARDENING_ROLLOUT.md): admin and session changes
- [PRODUCTION_READINESS.md](PRODUCTION_READINESS.md): operating rules and known limits

## How it works

```mermaid
flowchart LR
  Web[Web app] --> API[Backend API]
  Ext[Chrome extension] --> API
  API --> DB[(PostgreSQL)]
  API --> Queue[(Redis queue)]
  API --> AI[Gemini AI]
  Queue --> Worker[Worker]
  Worker --> DB
  Worker --> AI
  Worker --> Browser[Automation browser]
  Browser --> LinkedIn[LinkedIn]
  API --> Platforms[Social platform APIs]
```

| Area | Built with |
|---|---|
| Web app | React 19, TypeScript, Vite, Tailwind CSS |
| API and worker | Node.js, Express, TypeScript, Prisma, BullMQ |
| Browser automation | Puppeteer |
| Data | PostgreSQL and Redis |
| AI | Google Gemini |
| Extension | Chrome Manifest V3, esbuild |

```text
backend/
  prisma/       Database schema and migrations
  scripts/      Backup, restore-check and monitoring scripts
  src/routes/   API endpoints
  src/services/ Campaigns, LinkedIn automation, AI, posting and safety rules
  src/queue/    Background worker
frontend/src/
  views/        Pages
  components/   Shared interface parts
chrome-extension/src/
  content/      Draft panel shown on LinkedIn
  background/   Calls to the backend
```

## Tests

```sh
cd backend && npm test
cd frontend && npm test
```

These tests do not check the live LinkedIn site, which can change at any time. To check it, run **Settings → LinkedIn account → LinkedIn health check**. It is read-only: it does not click, type or send anything.

## Troubleshooting

| Problem | What to do |
|---|---|
| The web app cannot reach the backend | Check that the backend is running and `PORT=5050` is set |
| Campaigns never send | Check that the worker is running, then read the **Right now** box on the campaign page |
| A campaign is waiting | It may be outside working hours or at a limit. It resumes by itself |
| An invite says **Needs review** | Open the person on LinkedIn, check whether the invite is pending, and mark the result |
| LinkedIn signed out | Sign in again under **Settings → LinkedIn account**, then resume the campaign |
| AI drafts fail | Check `GEMINI_API_KEY`, then restart the backend and worker |
| The Admin Console is missing | Check that your exact login email is in `ADMIN_EMAILS`, then restart the backend |
