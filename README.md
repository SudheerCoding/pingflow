# Pingflow

**AI-powered lead generation delivered via Telegram.**

Pingflow continuously monitors LinkedIn, Reddit, X/Twitter, Hacker News, and web search for buying signals — then delivers qualified prospects directly to your Telegram with intent scores, company context, pain points, and a pre-drafted outreach message. Reply **GO** to send, **SKIP** to dismiss, or **EDIT** to customize.

---

## Features

- **Scout-Sniper Pipeline** — Multi-source discovery (LinkedIn, Reddit, X, HN, web) with two-level AI analysis
- **Intent Scoring (0–100)** — Gemini 2.5 Flash for fast keyword extraction, DeepSeek R1 / Claude for deep analysis
- **Telegram Bot** — Full conversational interface with inline buttons for lead approval
- **Credit-Based Billing** — Free (30 credits/mo) → Pro ($49/mo, 600 credits) → Team ($149/mo, 2,000 credits)
- **Lead CRM** — Supabase-backed pipeline with status tracking, notes, tags, and follow-up scheduling
- **Daily Heartbeat** — Proactive 9 AM briefing for Pro+ users with top leads and follow-up reminders
- **REST API** — Hono-based API for the built-in dashboard UI
- **Dashboard UI** — Bento-grid command center served at `/dashboard`
- **Stripe + PayPal Integration** — Webhook-driven credit reset on subscription events

---

## Quick Start

### 1. Prerequisites

- Node.js 22+
- A [Supabase](https://supabase.com) project
- A Telegram bot token from [@BotFather](https://t.me/BotFather)
- An [Anthropic API key](https://console.anthropic.com/settings/keys)

### 2. Clone & Install

```bash
git clone https://github.com/YOUR_USERNAME/pingflow.git
cd pingflow
npm install
```

### 3. Configure Environment

```bash
cp .env.example .env
# Edit .env with your credentials
```

Minimum required values:

```env
SUPABASE_URL=https://your-project.supabase.co
SUPABASE_ANON_KEY=your-anon-key
SUPABASE_SERVICE_ROLE_KEY=your-service-role-key
ANTHROPIC_API_KEY=sk-ant-...
TELEGRAM_BOT_TOKEN=123456:ABC-your-bot-token
```

### 4. Run Database Migrations

In your [Supabase SQL Editor](https://app.supabase.com/project/_/sql), run the migrations in order:

```
supabase/migrations/001_initial_schema.sql
supabase/migrations/002_pingflow_users_leads_memory.sql
supabase/migrations/003_credits_system.sql
```

Or using the Supabase CLI:

```bash
supabase db push
```

### 5. Start the Bot

```bash
# Development (long polling)
npm run dev

# Production (webhook mode)
PINGFLOW_WEBHOOK_URL=https://your-domain.com/webhook npm start
```

---

## Bot Commands

| Command | Description |
|---------|-------------|
| `/start` | Welcome & onboarding |
| `/help` | Full command reference |
| `/scan` | Trigger a mock lead scan (3 test leads) |
| `/scout` | Run real Scout-Sniper scan (requires API keys) |
| `/leads` | View active lead pipeline |
| `/heartbeat` | Get your daily briefing on-demand |
| `/credits` | Check credit balance |
| `/memory` | View stored memories |
| `/remember <text>` | Save a memory manually |
| `/model` | Switch AI model |
| `/think` | Set thinking level |
| `/stats` | Usage statistics |
| `/status` | System health check |
| `/new` | Reset conversation |

**Lead approval commands** (reply to a lead notification):

- `GO` — Send the drafted outreach
- `SKIP` — Dismiss and archive the lead
- `EDIT <your message>` — Customize the draft, then re-prompt

---

## Project Structure

```
pingflow/
├── src/
│   ├── pingflow/
│   │   ├── api/
│   │   │   └── routes.ts          # REST API (Hono)
│   │   ├── conversations/
│   │   │   └── onboarding.ts      # Multi-step onboarding wizard
│   │   ├── middleware/
│   │   │   ├── logging.ts         # Request logging
│   │   │   ├── rate-limit.ts      # Per-user rate limiting
│   │   │   └── user.ts            # Auto-register Telegram users
│   │   ├── services/
│   │   │   ├── credits.ts         # Credit system + Stripe webhooks
│   │   │   ├── health.ts          # Self-healing health dashboard
│   │   │   └── heartbeat.ts       # Daily proactive briefing (cron)
│   │   ├── skills/
│   │   │   ├── approval-loop.ts   # GO/SKIP/EDIT state machine
│   │   │   ├── lead-gen-skill.ts  # Scout-Sniper pipeline (production)
│   │   │   └── lead-gen.ts        # Mock lead gen + notification helpers
│   │   ├── ui/
│   │   │   ├── app.html           # Standalone SPA (demo server)
│   │   │   └── dashboard.ts       # Bento dashboard HTML generator
│   │   ├── bot.ts                 # grammY bot factory
│   │   ├── commands.ts            # All slash command handlers
│   │   ├── demo-server.ts         # Standalone demo server (no Supabase needed)
│   │   ├── handlers.ts            # Core message processing loop
│   │   ├── index.ts               # Public exports
│   │   ├── main.ts                # Application entry point
│   │   └── types.ts               # Shared TypeScript types
│   └── supabase/
│       ├── client.ts              # Supabase client singleton
│       └── types.ts               # Database schema types
├── supabase/
│   └── migrations/
│       ├── 001_initial_schema.sql          # Profiles, sessions, messages
│       ├── 002_pingflow_users_leads_memory.sql  # Users, leads, memory
│       └── 003_credits_system.sql          # Credits + Stripe events
├── .env.example
├── Dockerfile
├── docker-compose.yml
├── package.json
└── tsconfig.json
```

---

## Architecture

### Scout-Sniper Pipeline

```
User triggers /scout
       │
       ▼
  SCOUT PHASE
  ┌──────────────────────────────────────┐
  │  Firecrawl → LinkedIn posts          │
  │  Apify → Reddit / X / HN            │
  │  Brave Search → web signals          │
  └───────────────────┬──────────────────┘
                      │ Raw signals
       ▼
  SNIPER PHASE — Level 1 (Fast)
  ┌──────────────────────────────────────┐
  │  Gemini 2.5 Flash                    │
  │  Keyword extraction + relevance score│
  │  Fallback: GPT-5 Nano → heuristic   │
  └───────────────────┬──────────────────┘
                      │ Filtered signals (score > threshold)
       ▼
  SNIPER PHASE — Level 2 (Deep)
  ┌──────────────────────────────────────┐
  │  DeepSeek R1 (chain-of-thought)      │
  │  Lead analysis + outreach draft      │
  │  Premium (score ≥ 90): Claude Sonnet │
  └───────────────────┬──────────────────┘
                      │ Qualified leads
       ▼
  TELEGRAM NOTIFICATION
  ┌──────────────────────────────────────┐
  │  Intent score + company info         │
  │  Pain points + buying signals        │
  │  Pre-drafted personalized message    │
  │  GO / SKIP / EDIT inline buttons     │
  └──────────────────────────────────────┘
```

### Credit System

| Tier | Credits/Month | Price | Features |
|------|--------------|-------|----------|
| Free | 30 | $0 | Basic scanning, no heartbeat |
| Pro | 600 | $49/mo | Heartbeat, deep analysis, 5 sources |
| Team | 2,000 | $149/mo | Priority support, 10 sources |
| Enterprise | 10,000+ | Custom | Full access |

Credit costs: Lead scan = 1 credit, Deep analysis = 2 credits, Heartbeat = 1 credit.

---

## Docker

```bash
# Build and run
docker compose up --build

# Run in background
docker compose up -d

# View logs
docker compose logs -f pingflow
```

The dashboard is available at `http://localhost:8787/dashboard`.

---

## Demo Mode

Run the standalone demo server (no Telegram bot, no Supabase required):

```bash
npm run demo
# Opens at http://localhost:3000
```

Demo credentials: `demo@pingflow.ai` / `demo123`

---

## Environment Variables

See [`.env.example`](.env.example) for the full list. The minimum required variables are:

- `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`
- `ANTHROPIC_API_KEY`
- `TELEGRAM_BOT_TOKEN`

---

## License

MIT
