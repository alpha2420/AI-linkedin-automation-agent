# LinkedIn AI Assistant (Chrome Extension)

A Manifest V3 Chrome extension that adds AI-personalized drafting to LinkedIn — message replies, comment replies, connection notes, and post drafts — directly inside LinkedIn's own UI. It calls the existing `AI-linkedin-automation-agent` backend's HTTP API as a client; it does not modify or depend on any backend/frontend code changes.

It never auto-sends anything: every draft is inserted into LinkedIn's compose box for you to review, edit, and send yourself by clicking LinkedIn's own native Send/Post/Connect button.

## Why this exists

The project's existing Puppeteer-based automation runs server-side and has known reliability gaps typing into LinkedIn's `contenteditable` boxes (see `backend/src/services/linkedin/humanEngine.ts`). This extension runs in your real browser session instead — same JS realm as LinkedIn's own code, real IP/cookies/fingerprint, no cross-process automation boundary — which is both more reliable for text insertion and lower-risk from a platform-detection standpoint. See the project's chat history / plan doc for the full rationale.

## Setup

```sh
cd chrome-extension
npm install
npm run build       # or `npm run watch` during development
```

This produces `dist/` — a complete unpacked extension.

### Load it in Chrome

1. Go to `chrome://extensions`.
2. Enable **Developer mode** (top right).
3. Click **Load unpacked** and select `chrome-extension/dist`.
4. Pin the extension, click its icon, and sign in with your LinkedIn AI Assistant backend account (same login as the main web app).
5. Open **Settings** (persona editor + backend URL) from the popup's "Persona & backend settings" link.

Default backend target is production (`https://go4database.in/linkedin-api`). Switch to `http://localhost:5050` in Settings if you're running the backend locally.

## What it does per LinkedIn context

| Context | Trigger | Backend endpoint | Notes |
|---|---|---|---|
| Message reply | Focus a conversation's message box | `POST /api/inbox/suggest` | Reads the visible conversation, drafts a reply |
| Comment reply | Focus a comment box under an existing comment | `POST /api/comments/suggest` | Reads the comment being replied to |
| Connection note | "Add a note" dialog when connecting | `POST /api/linkedin/connections/generate` | **Labeled "Template," not "AI"** — this backend endpoint is plain server-side string templating, not an LLM call |
| Post draft | "Start a post" composer | `POST /api/posts/generate` | Needs a topic/post-type input first (not "personalize incoming text" like the others) |

Each feature can be toggled off independently from the popup.

## Manual QA checklist

This manipulates live linkedin.com DOM, so there's no unit-test substitute. Before relying on it:

- **Build**: `npm run build` produces no errors; `chrome://extensions` shows it loaded with zero manifest warnings.
- **Auth**: sign in, confirm the popup shows your email; sign out, confirm it returns to the login form; restart Chrome, confirm the session persists.
- **Settings**: persona fields load/save via `GET`/`PUT /api/memory`; backend URL switch actually changes which origin is called; each feature toggle independently hides/shows its panel.
- **Context detection** (use a personal test account, low-stakes data only — never a stranger, to avoid appearing automated): navigating to a message thread, opening a comment box, opening "Add a note," and opening "Start a post" each show the correctly-labeled panel; the panel does *not* appear on unrelated inputs (search box, profile edit fields, etc.); switching threads re-anchors cleanly.
- **Text insertion** (the core reliability feature): Regenerate, hand-edit, Insert — verify the text lands exactly, LinkedIn's own character counter updates (proves real input events fired), clicking Insert twice replaces rather than duplicates, and typing afterward still works normally. For low-stakes cases only, manually click LinkedIn's own Send/Post — the extension will never do this for you.
- **Degraded mode**: stop the backend (or point Settings at an unreachable URL) and confirm a clean error state, not a stuck spinner.

## Project layout

```
src/
  background/   # service worker — owns all fetch() calls to the backend
  content/      # DOM-only: context detection, text insertion, floating panel UI
  popup/        # login, session status, feature toggles
  options/      # persona (AIMemory) editor, backend URL setting
  shared/       # types, message contracts, chrome.storage helpers, constants
```
