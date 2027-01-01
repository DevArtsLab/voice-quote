# QuoteAI — Voice-Powered Insurance Quote Builder

> An AI-native insurance quoting experience built with Angular 21, GraphQL, Vapi voice AI, and GenUI — featuring a liquid-glass UI that adapts in real time based on who's asking.

[![Live Demo](https://img.shields.io/badge/Live%20Demo-voice--quote.netlify.app-blue?style=for-the-badge&logo=netlify)](https://voice-quote.netlify.app)
[![Backend](https://img.shields.io/badge/Backend-fly.io-purple?style=for-the-badge&logo=fly.io)](https://quote-builder-backend.fly.dev/graphql)
[![GitHub](https://img.shields.io/badge/Repo-DevArtsLab%2Fvoice--quote-black?style=for-the-badge&logo=github)](https://github.com/DevArtsLab/voice-quote)

---

## Contents

- [Screenshots](#screenshots)
- [Features](#features)
- [Tech Stack](#tech-stack)
- [Architecture](#architecture)
- [Local Development](#local-development)
- [Deployment](#deployment)
- [GraphQL API](#graphql-api)
- [Vapi Voice Flow](#vapi-voice-flow)
- [Project Structure](#project-structure)
- [License](#license)

---

## Screenshots

### Step 1 — Choose your line of business

![LOB Selection](docs/screenshots/01-lob-selection.png)

---

### Step 2 — AI-powered coverage selection

The GenUI provider chain generates a personalised UI spec in real time: recommended coverages are badged, the theme shifts to match the product, and an AI Insight banner surfaces contextual advice.

![Coverage Selection](docs/screenshots/02-coverage-selection.png)

---

### Step 3 — Coverages selected with live total

Selecting coverages updates the running monthly premium instantly. AI-picked options are highlighted.

![Coverages Selected](docs/screenshots/03-coverage-selected.png)

---

### Step 4 — Applicant details

Clean glass-morphism form. The "Review Quote" button stays disabled until both fields pass validation.

![Applicant Info](docs/screenshots/04-applicant-info.png)

![Applicant Filled](docs/screenshots/05-applicant-filled.png)

---

### Step 5 — Quote summary (Draft)

A `createQuote` GraphQL mutation fires on load. The card shows all selected coverages, applicant info, and total premium.

![Quote Summary](docs/screenshots/06-quote-summary.png)

---

### Step 6 — Real-time approval via GraphQL Subscription

Clicking Submit fires `submitQuote`. A WebSocket subscription delivers the live status update — the card turns green with "✓ Quote Approved!" within ~1.5 seconds.

![Quote Approved](docs/screenshots/07-quote-approved.png)

---

## Features

- **🎙️ Voice-first UX** — Vapi voice AI guides users through the entire quote flow hands-free, filling form fields and navigating steps via tool calls
- **🤖 GenUI (Generative UI)** — The GenUI provider chain generates a personalised UI spec per user: custom themes, AI-recommended coverages, contextual copy
- **💎 Liquid Glass design system** — CSS variable–driven glass-morphism with per-LOB colour palettes, animations, and micro-interactions
- **⚡ Real-time subscriptions** — GraphQL WebSocket subscriptions deliver live quote status updates
- **📡 Server-Sent Events** — Vapi tool calls are broadcast from the backend to the Angular frontend via SSE
- **🔒 Secrets never in source** — API keys resolve from macOS Keychain via `secrets.env.tpl` and are served to the browser only via `/api/config` at runtime

---

## Tech Stack

| Layer              | Technology                                                    |
| ------------------ | ------------------------------------------------------------- |
| **Frontend**       | Angular 21 · Standalone components · Signals · TailwindCSS v4 |
| **GraphQL client** | Apollo Angular v14 · HTTP + WebSocket split link              |
| **Backend**        | Node.js · Express 4 · Apollo Server v6                        |
| **GraphQL server** | Schema-first SDL · graphql-ws subscriptions · PubSub          |
| **AI — GenUI**     | Devin ACP · Ollama · OpenAI-compatible · Anthropic fallback   |
| **AI — Voice**     | Vapi Web SDK · SSE tool-call bridge                           |
| **Deployment**     | Netlify (frontend) · Fly.io (backend)                         |

---

## Architecture

```
┌─────────────────────────────────────────┐
│          Angular SPA (Netlify)          │
│                                         │
│  ┌──────────┐  ┌──────────────────────┐ │
│  │  Quote   │  │  VoiceMicButton      │ │
│  │  Wizard  │  │  (Vapi Web SDK)      │ │
│  │  Steps   │  └──────────┬───────────┘ │
│  └────┬─────┘             │             │
│       │ Apollo            │ SSE events  │
│       │ GraphQL           │             │
└───────┼───────────────────┼─────────────┘
        │                   │
        ▼                   ▼
┌─────────────────────────────────────────┐
│         Express Backend (Fly.io)        │
│                                         │
│  /graphql   ── Apollo Server v6         │
│  /api/generate-ui ── GenUI chain        │
│  /api/vapi-webhook ── Tool call handler │
│  /api/events  ── SSE broadcast          │
│  /api/config  ── Public key delivery    │
└─────────────────────────────────────────┘
        │
        ▼
┌──────────────────┐   ┌───────────────┐
│  GenUI providers │   │   Vapi API    │
│  (UI specs)      │   │  (Voice AI)   │
└──────────────────┘   └───────────────┘
```

---

## Local Development

### Prerequisites

- Node.js 22.18+
- Angular CLI 21: `pnpm add -g @angular/cli`
- Fly CLI (optional, for backend deploy): `brew install flyctl`

### 1. Clone

```bash
git clone https://github.com/DevArtsLab/voice-quote.git
cd voice-quote
```

### 2. Backend

Secrets resolve from macOS Keychain via `secrets.env.tpl` (`keychain://devartslab-voice-quote/*` refs). Run from the repo root:

```bash
pnpm --dir backend install
vault envrun secrets.env.tpl -- pnpm --dir backend start
# GraphQL: http://localhost:$PORT/graphql (PORT from secrets.env.tpl, default 4000)
```

Env vars declared in `secrets.env.tpl`:

```env
# GenUI provider: LLM_* set = LLM endpoint (Cloudflare Workers AI,
# Groq, Ollama); unset = Anthropic fallback
LLM_BASE_URL=https://api.cloudflare.com/client/v4/accounts/<acct>/ai/v1
LLM_MODEL=@cf/meta/llama-3.3-70b-instruct-fp8-fast
LLM_API_KEY=your-llm-key
ANTHROPIC_API_KEY=your-anthropic-key
ANTHROPIC_MODEL=claude-sonnet-5

# Vapi voice
VAPI_API_KEY=your-vapi-public-key
VAPI_PRIVATE_KEY=your-vapi-private-key
VAPI_ASSISTANT_ID=your-assistant-id

# Server
PORT=4000
FRONTEND_URL=http://localhost:4200
```

**GenUI LLM providers** (tried in order):

- Tool-less Devin ACP via `devin acp --agent-type summarizer` when the CLI is installed and authenticated; no separate LLM key is required. `GENUI_DEVIN=0` disables it.
- Ollama local fallback: `OLLAMA_BASE_URL` (default `http://localhost:11434`), `OLLAMA_MODEL` optional.
- Optional OpenAI-compatible endpoint: `OPENROUTER_API_KEY` or legacy `LLM_API_KEY`; `OPENROUTER_BASE_URL`, `LLM_BASE_URL`, `LLM_MODEL`, and `LLM_MODELS` configure the endpoint and model.
Without `vault`: create `backend/.env` with those vars (gitignored; `dotenv` loads it on start), then run `pnpm --dir backend start` directly.

### 3. Frontend

```bash
cd frontend
pnpm install
pnpm start
# App: http://localhost:4200
```

---

## Deployment

### Frontend → Netlify

Connect `DevArtsLab/voice-quote` on [netlify.com](https://netlify.com). The `netlify.toml` at repo root handles everything — base directory, build command, SPA redirects, and `API_BASE_URL` injection.

### Backend → Fly.io

```bash
cd backend
fly auth login
fly launch --name quote-builder-backend --no-deploy
fly secrets set \
  ANTHROPIC_API_KEY="your-anthropic-key" \
  ANTHROPIC_MODEL="<anthropic-model>" \
  LLM_API_KEY="your-llm-key" \
  VAPI_API_KEY="your-vapi-public-key" \
  VAPI_PRIVATE_KEY="your-vapi-private-key" \
  VAPI_ASSISTANT_ID="your-assistant-id" \
  FRONTEND_URL="https://voice-quote.netlify.app"
fly deploy
```

---

## GraphQL API

**Queries**

```graphql
query {
  coverageOptions(lineOfBusiness: auto) {
    id
    name
    monthlyPremium
    recommended
  }
}
```

**Mutations**

```graphql
mutation CreateQuote($input: QuoteInput!) {
  createQuote(input: $input) {
    id
    status
    totalMonthlyPremium
  }
}
mutation SubmitQuote($id: ID!) {
  submitQuote(id: $id) {
    id
    status
  }
}
```

**Subscriptions**

```graphql
subscription OnStatusUpdate($id: ID!) {
  quoteStatusUpdated(id: $id) {
    id
    status
  }
}
```

---

## Vapi Voice Flow

The voice assistant guides users through the wizard by calling backend tools:

| Tool                 | What it does                               |
| -------------------- | ------------------------------------------ |
| `fill_form_field`    | Sets a form field value (LOB, name, email) |
| `highlight_coverage` | Visually highlights a coverage card        |
| `advance_step`       | Navigates the wizard to the next step      |
| `submit_quote`       | Triggers the GraphQL quote submission      |

Tool calls flow: **Vapi → POST `/api/vapi-webhook` → SSE → Angular `VapiService`**

Get the full tool definitions:

```bash
curl https://quote-builder-backend.fly.dev/api/vapi-tools
```

---

## Project Structure

```
quote-builder/
├── backend/
│   ├── src/
│   │   ├── index.js          # Express + Apollo Server
│   │   ├── schema.graphql    # SDL schema
│   │   ├── resolvers.js      # Query / Mutation / Subscription
│   │   ├── genui.js          # GenUI provider chain
│   │   ├── devin-bridge.js   # Tool-less Devin ACP provider
│   │   ├── vapi-tools.js     # Vapi tool definitions + SSE broadcast
│   │   └── data.js           # In-memory seed data
│   └── fly.toml
├── frontend/
│   ├── src/app/
│   │   ├── quote-wizard/     # Wizard shell + step components
│   │   ├── services/         # VapiService, GenUIService, QuoteStoreService
│   │   ├── components/       # VoiceMicButton, AnimatedBackground
│   │   └── graphql/          # Apollo queries, mutations, subscriptions
│   └── src/environments/     # Dev + prod environment files
├── docs/screenshots/         # README screenshots
└── netlify.toml
```

---

## License

MIT © [DevArtsLab](https://github.com/DevArtsLab)
