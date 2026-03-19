/**
 * Ping Flow — Production Demo Server (Sprint 4)
 *
 * Complete standalone server with:
 * - Auth: registration, login, email OTP verification
 * - Full mock API (leads, signals, settings)
 * - Product-first SPA UI
 * - PayPal payment gateway (sandbox from .env)
 * - Help widget with conversational AI chat
 *
 * Run: npx tsx src/pingflow/demo-server.ts
 */

import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const APP_HTML = readFileSync(resolve(__dirname, "ui/app.html"), "utf-8");

const app = new Hono();
app.use("*", cors());

// ══════════════════════════════════════════════════════════════════════════════
// Mock Auth Store (in-memory for demo)
// ══════════════════════════════════════════════════════════════════════════════

const USERS: Record<string, { id: string; email: string; name: string; password: string; verified: boolean; otp?: string; otpExpires?: number; tier: string; createdAt: string }> = {};
const SESSIONS: Record<string, string> = {}; // token -> userId

// Pre-seed demo user
USERS["demo@pingflow.ai"] = {
  id: "demo-user-001", email: "demo@pingflow.ai", name: "Sudheer",
  password: "demo123", verified: true, tier: "growth", createdAt: "2025-11-15T00:00:00Z",
};

function genId() { return "u-" + Math.random().toString(36).slice(2, 10); }
function genToken() { return "pf_" + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2); }
function genOtp() { return String(Math.floor(100000 + Math.random() * 900000)); }

// ══════════════════════════════════════════════════════════════════════════════
// Auth API
// ══════════════════════════════════════════════════════════════════════════════

// Register
app.post("/api/auth/register", async (c) => {
  const { email, name, password } = await c.req.json();
  if (!email || !name || !password) return c.json({ error: "All fields required" }, 400);
  if (password.length < 6) return c.json({ error: "Password must be at least 6 characters" }, 400);
  if (USERS[email]) return c.json({ error: "Email already registered" }, 409);

  const otp = genOtp();
  const user = { id: genId(), email, name, password, verified: false, otp, otpExpires: Date.now() + 600_000, tier: "solo", createdAt: new Date().toISOString() };
  USERS[email] = user;

  console.log(`\n  📧 OTP for ${email}: ${otp}\n`); // Would send email in production
  return c.json({ success: true, message: "Account created. Check your email for verification code.", requiresVerification: true });
});

// Verify OTP
app.post("/api/auth/verify", async (c) => {
  const { email, otp } = await c.req.json();
  const user = USERS[email];
  if (!user) return c.json({ error: "Account not found" }, 404);
  if (user.verified) return c.json({ error: "Already verified" }, 400);
  if (user.otp !== otp) return c.json({ error: "Invalid verification code" }, 400);
  if (user.otpExpires && Date.now() > user.otpExpires) return c.json({ error: "Code expired. Request a new one." }, 400);

  user.verified = true;
  delete user.otp;
  delete user.otpExpires;

  const token = genToken();
  SESSIONS[token] = user.id;
  return c.json({ success: true, token, user: { id: user.id, name: user.name, email: user.email, tier: user.tier } });
});

// Resend OTP
app.post("/api/auth/resend-otp", async (c) => {
  const { email } = await c.req.json();
  const user = USERS[email];
  if (!user) return c.json({ error: "Account not found" }, 404);
  if (user.verified) return c.json({ error: "Already verified" }, 400);

  const otp = genOtp();
  user.otp = otp;
  user.otpExpires = Date.now() + 600_000;
  console.log(`\n  📧 Resent OTP for ${email}: ${otp}\n`);
  return c.json({ success: true, message: "New code sent to your email." });
});

// Login
app.post("/api/auth/login", async (c) => {
  const { email, password } = await c.req.json();
  const user = USERS[email];
  if (!user || user.password !== password) return c.json({ error: "Invalid email or password" }, 401);
  if (!user.verified) return c.json({ error: "Please verify your email first", requiresVerification: true, email }, 403);

  const token = genToken();
  SESSIONS[token] = user.id;
  return c.json({ success: true, token, user: { id: user.id, name: user.name, email: user.email, tier: user.tier } });
});

// Logout
app.post("/api/auth/logout", (c) => {
  const auth = c.req.header("Authorization");
  if (auth) delete SESSIONS[auth.replace("Bearer ", "")];
  return c.json({ success: true });
});

// ══════════════════════════════════════════════════════════════════════════════
// Help / Chat API (mock conversational AI)
// ══════════════════════════════════════════════════════════════════════════════

// Knowledge base — self-learning structure: each response can be extended
// with user-submitted feedback in production (stored in Supabase).
const HELP_KB: Array<{ patterns: string[]; reply: string; category: string }> = [
  {
    patterns: ["pricing", "price", "cost", "how much", "plan", "subscribe", "pay"],
    category: "pricing",
    reply: "We have two plans:\n\n**Solo** — **$29/month**\nUp to 50 qualified leads/month, AI scoring, draft outreach messages, Telegram delivery, and email support.\n\n**Growth** — **$79/month**\nUp to 150 leads/month, plus daily auto-scans, up to 3 team members, shared pipeline, and priority support (4h response).\n\nBoth include a **14-day free trial**. No credit card required to start. You can cancel anytime.\n\nOur pricing is based on actual infrastructure costs per lead (~$0.008) plus platform, support, and margin. No hidden fees.",
  },
  {
    patterns: ["lead", "prospect", "customer", "find", "discover", "qualify"],
    category: "leads",
    reply: "Ping Flow uses AI to find potential customers who are already talking about the problems your product solves.\n\nHere's how it works:\n1. You describe your ideal customer using keywords\n2. AI scans public conversations across the web 24/7\n3. Each person gets scored 0-100 on buying intent\n4. You get a ready-to-send message drafted by AI\n\nA 'qualified lead' means someone scored 40+ on buying intent. We don't count duplicates — if we find the same person twice, it still counts as one lead.",
  },
  {
    patterns: ["cancel", "unsubscribe", "stop", "end subscription"],
    category: "cancellation",
    reply: "You can cancel anytime from your **Settings** page.\n\n• Your access continues until the end of your billing period\n• No cancellation fees\n• No questions asked\n• All your existing leads remain accessible\n\nIf you need help cancelling, just let me know and I'll walk you through it.",
  },
  {
    patterns: ["telegram", "notification", "alert", "bot", "message"],
    category: "telegram",
    reply: "Ping Flow delivers leads directly to your **Telegram**. Here's the flow:\n\n1. We find a potential customer\n2. AI drafts a personalized message\n3. You get a Telegram notification with the lead details\n4. Tap to approve, edit, or skip\n\nIt's like having a sales assistant in your pocket — you can manage your entire pipeline from Telegram without opening a dashboard.",
  },
  {
    patterns: ["scan", "search", "monitor", "keyword"],
    category: "scanning",
    reply: "A scan searches across public conversations using your target keywords.\n\nPing Flow finds relevant discussions, identifies potential buyers, scores them on intent, and drafts personalized outreach. Most scans complete in under 30 seconds.\n\nWith the **Growth** plan, you get daily auto-scans every morning, so fresh leads are waiting when you start your day.",
  },
  {
    patterns: ["refund", "money back", "guarantee"],
    category: "refunds",
    reply: "We offer a **full refund within 14 days**, no questions asked.\n\nJust reach out here in the chat or email **support@pingflow.ai** and we'll process it immediately.\n\nWe believe in the product — if it doesn't work for you, you shouldn't pay for it.",
  },
  {
    patterns: ["support", "help", "contact", "email", "human", "person", "talk"],
    category: "support",
    reply: "You can reach us in several ways:\n\n• **This chat** — I can answer most questions instantly\n• **Email** — support@pingflow.ai\n\n**Response times:**\n• Solo plan: Email support, 24h response\n• Growth plan: Priority support, 4h response\n\nIf I can't help with something specific, I'll connect you with a team member right away.",
  },
  {
    patterns: ["score", "scoring", "rating", "intent", "quality"],
    category: "scoring",
    reply: "Every lead gets an **AI score from 0-100** based on:\n\n• **Buying intent** — How actively are they looking for a solution?\n• **Urgency** — Do they need it now or are they browsing?\n• **Fit** — How well do they match your ideal customer profile?\n\nLeads scored **80+** are flagged as urgent. You'll always see the highest-scored leads first so you can prioritize your time effectively.",
  },
  {
    patterns: ["privacy", "data", "security", "share", "sell"],
    category: "privacy",
    reply: "Your data stays yours. Here's our privacy commitment:\n\n• We **never share** your leads with anyone\n• We **never sell** your data\n• We only scan **public** posts and comments\n• Your keywords and pipeline data are encrypted\n• We're GDPR-aware and working toward formal compliance\n\nQuestions about data handling? Email privacy@pingflow.ai.",
  },
  {
    patterns: ["limit", "quota", "run out", "upgrade"],
    category: "limits",
    reply: "If you reach your monthly lead limit:\n\n• You'll be **notified** before it happens\n• All your **existing leads remain fully accessible**\n• You can **upgrade instantly** from Settings\n• The limit resets at the start of your billing cycle\n\nSolo gives you 50 leads/month, Growth gives you 150. Most solo founders find 50 plenty for their first few months.",
  },
];

// Track question patterns for self-learning (in production, store in Supabase)
const QUESTION_LOG: Array<{ q: string; matched: string | null; ts: number }> = [];

app.post("/api/help/chat", async (c) => {
  const { message } = await c.req.json();
  const msg = (message || "").toLowerCase().trim();

  let reply = "";
  let matched: string | null = null;

  // Greeting detection
  if (/^(hi|hello|hey|yo|sup|howdy|good\s)/i.test(msg)) {
    reply = "Hi there! I'm your Ping Flow assistant. How can I help?\n\nI can answer questions about:\n• Pricing & plans\n• How lead discovery works\n• Scoring & quality\n• Telegram integration\n• Cancellation & refunds\n• Privacy & data";
    matched = "greeting";
  }

  // Thank you
  if (!reply && /^(thanks|thank|cheers|great|perfect|awesome|cool|got it)/i.test(msg)) {
    reply = "You're welcome! Let me know if you have any other questions. I'm always here.";
    matched = "thanks";
  }

  // Match against knowledge base
  if (!reply) {
    for (const entry of HELP_KB) {
      if (entry.patterns.some(p => msg.includes(p))) {
        reply = entry.reply;
        matched = entry.category;
        break;
      }
    }
  }

  // Fallback
  if (!reply) {
    reply = "I'm not sure about that specific question, but I'm learning! Here's what I can help with:\n\n• **Pricing** — Plans and costs\n• **Leads** — How discovery works\n• **Scoring** — How we rate prospects\n• **Telegram** — Notification setup\n• **Cancellation** — How to cancel\n• **Privacy** — Data handling\n\nOr email **support@pingflow.ai** for anything else.";
    matched = null;
  }

  // Log for self-learning
  QUESTION_LOG.push({ q: msg, matched, ts: Date.now() });
  if (QUESTION_LOG.length > 200) QUESTION_LOG.shift();

  // Simulate AI thinking delay
  await new Promise(r => setTimeout(r, 400 + Math.random() * 800));
  return c.json({ reply, category: matched, timestamp: new Date().toISOString() });
});

// ══════════════════════════════════════════════════════════════════════════════
// Mock Data
// ══════════════════════════════════════════════════════════════════════════════

const NOW = Date.now();
const HOUR = 3600_000;
const DAY = 86400_000;

const DEMO_LEADS = [
  {
    id: "lead-001", contactName: "Sarah Chen", contactEmail: "sarah@startuphq.io",
    contactCompany: "StartupHQ", contactRole: "Founder & CEO", contactChannel: "telegram",
    status: "new", source: "linkedin", score: 92, priority: "urgent",
    summary: "Solo founder searching for lightweight Telegram CRM — perfect ICP match",
    draftMessage: "Hi Sarah! I saw your LinkedIn post about needing a simpler CRM for your startup. I'm building Ping Flow — an AI assistant inside Telegram that auto-tracks leads and follow-ups. Would love to give you early access. Interested?",
    buyingSignals: ["Actively looking for CRM", "Frustrated with Salesforce", "Solo founder"],
    painPoints: ["Manual spreadsheet tracking", "Too many tools", "Needs mobile-first"],
    recommendedApproach: "Direct DM — she's actively searching. Highlight Telegram-native angle.",
    notes: null, tags: ["saas", "founder", "high-intent"],
    intentKeywords: ["telegram crm", "lightweight crm"],
    sourceUrl: "https://linkedin.com/posts/sarahchen/crm-frustration",
    nextFollowupAt: null, lastContactedAt: null,
    createdAt: new Date(NOW - HOUR).toISOString(), updatedAt: new Date(NOW - HOUR).toISOString(),
  },
  {
    id: "lead-002", contactName: "Marcus Rivera", contactEmail: "marcus@agencyflow.com",
    contactCompany: "AgencyFlow", contactRole: "Agency Owner", contactChannel: "telegram",
    status: "contacted", source: "reddit", score: 87, priority: "high",
    summary: "Agency owner frustrated with Salesforce complexity — wants simpler pipeline",
    draftMessage: "Hey Marcus — saw your Reddit post about Salesforce being overkill. Totally feel that. I built Ping Flow specifically for lean teams: it lives inside Telegram and auto-scores your leads with AI. Happy to show you a quick demo?",
    buyingSignals: ["Posted about CRM pain", "Replied to CRM comparisons", "Agency owner"],
    painPoints: ["Salesforce too complex", "Expensive per-seat pricing", "Team adoption issues"],
    recommendedApproach: "Follow up in 2 days. Share comparison doc.",
    notes: "Sent intro message, awaiting reply. Mentioned he uses Telegram daily.",
    tags: ["agency", "crm-pain"],
    intentKeywords: ["sales pipeline", "crm alternative"],
    sourceUrl: "https://reddit.com/r/SaaS/comments/abc123",
    nextFollowupAt: new Date(NOW + DAY * 2).toISOString(),
    lastContactedAt: new Date(NOW - DAY).toISOString(),
    createdAt: new Date(NOW - DAY * 2).toISOString(), updatedAt: new Date(NOW - DAY).toISOString(),
  },
  {
    id: "lead-003", contactName: "Priya Sharma", contactEmail: null,
    contactCompany: "NeuralEdge AI", contactRole: "CTO", contactChannel: "twitter",
    status: "new", source: "twitter", score: 78, priority: "high",
    summary: "CTO exploring AI-powered sales tools for small team",
    draftMessage: "Hi Priya! Noticed your tweet about AI sales tools. We built Ping Flow — it finds and scores leads with AI, then manages everything via Telegram. No dashboard fatigue. Want a peek?",
    buyingSignals: ["Tweeted about AI sales tools", "Evaluating options"],
    painPoints: ["Too many dashboards", "Manual lead qualification"],
    recommendedApproach: "Engage on Twitter first, then move to DM.",
    notes: null, tags: ["ai-tools", "cto"],
    intentKeywords: ["ai sales automation"],
    sourceUrl: "https://x.com/priyasharma/status/1234567890",
    nextFollowupAt: null, lastContactedAt: null,
    createdAt: new Date(NOW - HOUR * 2).toISOString(), updatedAt: new Date(NOW - HOUR * 2).toISOString(),
  },
  {
    id: "lead-004", contactName: "Jake Tomlin", contactEmail: "jake@funnelmax.co",
    contactCompany: "FunnelMax", contactRole: "Indie Hacker", contactChannel: "telegram",
    status: "qualified", source: "hackernews", score: 71, priority: "medium",
    summary: "Indie hacker building SaaS — asked HN for lead scoring recommendations",
    draftMessage: "Hey Jake! Saw your HN post asking about lead scoring. Built exactly that — Ping Flow scores leads 0-100 using AI and manages everything in Telegram. Designed for indie hackers like us. Want to try it?",
    buyingSignals: ["Asked for recommendations", "Building SaaS product"],
    painPoints: ["Needs lead scoring", "Limited budget", "One-person team"],
    recommendedApproach: "Offer free trial. Emphasise indie-hacker angle.",
    notes: "Interested in API integration. Asked about pricing.",
    tags: ["indie-hacker", "lead-scoring"],
    intentKeywords: ["lead scoring"],
    sourceUrl: "https://news.ycombinator.com/item?id=9876543",
    nextFollowupAt: new Date(NOW + DAY).toISOString(),
    lastContactedAt: new Date(NOW - DAY * 3).toISOString(),
    createdAt: new Date(NOW - DAY * 5).toISOString(), updatedAt: new Date(NOW - DAY * 3).toISOString(),
  },
  {
    id: "lead-005", contactName: "Emma Wilson", contactEmail: null,
    contactCompany: "GrowthKit", contactRole: "Growth Lead", contactChannel: "twitter",
    status: "new", source: "twitter", score: 65, priority: "medium",
    summary: "Growth marketer looking for Telegram bot for client outreach",
    draftMessage: "Hi Emma! Your tweet about Telegram outreach caught my eye. Ping Flow automates exactly that — AI-powered lead discovery + Telegram-based pipeline management. Interested in early access?",
    buyingSignals: ["Interested in Telegram bots", "Growth marketing context"],
    painPoints: ["Manual outreach", "Client management overhead"],
    recommendedApproach: "Soft touch — she's exploring, not urgently buying.",
    notes: null, tags: ["growth", "outreach"],
    intentKeywords: ["telegram bot", "client outreach"],
    sourceUrl: "https://x.com/emmawilson/status/111222333",
    nextFollowupAt: null, lastContactedAt: null,
    createdAt: new Date(NOW - HOUR * 5).toISOString(), updatedAt: new Date(NOW - HOUR * 5).toISOString(),
  },
  {
    id: "lead-006", contactName: "David Park", contactEmail: "david@solonaut.io",
    contactCompany: "Solonaut", contactRole: "Solo Developer", contactChannel: "telegram",
    status: "contacted", source: "linkedin", score: 58, priority: "medium",
    summary: "Solo dev wanting to replace spreadsheet CRM with something lightweight",
    draftMessage: null,
    buyingSignals: ["Looking for CRM replacement", "Uses spreadsheets currently"],
    painPoints: ["Spreadsheet CRM", "No automation"],
    recommendedApproach: "Schedule demo call. Share case study.",
    notes: "Responded positively. Scheduling demo for next week.",
    tags: ["solopreneur"],
    intentKeywords: ["spreadsheet crm"],
    sourceUrl: "https://linkedin.com/posts/davidpark/crm-search",
    nextFollowupAt: new Date(NOW + DAY * 4).toISOString(),
    lastContactedAt: new Date(NOW - DAY * 2).toISOString(),
    createdAt: new Date(NOW - DAY * 7).toISOString(), updatedAt: new Date(NOW - DAY * 2).toISOString(),
  },
];

const DEMO_SETTINGS = {
  keywords: ["telegram bot", "ai assistant", "automate leads", "lightweight crm", "lead scoring", "solo founder crm"],
  sources: { linkedin: true, reddit: true, twitter: true, hackernews: true },
  heartbeatEnabled: true,
  heartbeatTime: "09:00",
  timezone: "Asia/Kolkata",
};

// ══════════════════════════════════════════════════════════════════════════════
// App API Routes
// ══════════════════════════════════════════════════════════════════════════════

app.get("/api/health", (c) => c.json({ status: "ok", service: "pingflow", version: "4.0.0", timestamp: new Date().toISOString(), mode: "demo" }));

app.get("/api/config", (c) => c.json({
  paypalClientId: process.env.PAYPAL_CLIENT_ID || "",
  paypalMode: process.env.PAYPAL_MODE || "sandbox",
}));

app.get("/api/me", (c) => {
  return c.json({
    user: {
      id: "demo-user-001", name: "Sudheer", email: "demo@pingflow.ai",
      tier: "growth", company: "Ping Flow", memberSince: "2025-11-15T00:00:00Z",
    },
    plan: {
      tier: "growth", leadsUsed: DEMO_LEADS.length, leadsLimit: 150,
      daysRemaining: 21, renewalDate: "2026-03-27",
    },
  });
});

app.get("/api/leads", (c) => {
  const status = c.req.query("status");
  const q = c.req.query("q")?.toLowerCase();
  const limit = parseInt(c.req.query("limit") ?? "20", 10);
  const offset = parseInt(c.req.query("offset") ?? "0", 10);
  let filtered = [...DEMO_LEADS];
  if (status && status !== "all") filtered = filtered.filter(l => l.status === status);
  if (q) filtered = filtered.filter(l => l.contactName.toLowerCase().includes(q) || l.contactCompany?.toLowerCase().includes(q) || l.summary.toLowerCase().includes(q));
  return c.json({ leads: filtered.slice(offset, offset + limit), total: filtered.length, limit, offset });
});

app.get("/api/leads/:id", (c) => {
  const lead = DEMO_LEADS.find(l => l.id === c.req.param("id"));
  if (!lead) return c.json({ error: "Lead not found" }, 404);
  return c.json({ lead });
});

app.patch("/api/leads/:id", async (c) => {
  const body = await c.req.json();
  const lead = DEMO_LEADS.find(l => l.id === c.req.param("id"));
  if (lead) Object.assign(lead, body);
  return c.json({ success: true, lead });
});

app.get("/api/signals", (c) => {
  const limit = parseInt(c.req.query("limit") ?? "20", 10);
  const signals = DEMO_LEADS.map(l => ({
    id: l.id, contactName: l.contactName, company: l.contactCompany,
    source: l.source, score: l.score, priority: l.priority,
    summary: l.summary, status: l.status, detectedAt: l.createdAt,
  }));
  return c.json({ signals: signals.slice(0, limit) });
});

app.post("/api/signals/scan", async (c) => {
  await new Promise(r => setTimeout(r, 2000));
  return c.json({ success: true, discovered: 12, qualified: 3 });
});

app.get("/api/settings", (c) => c.json({ settings: DEMO_SETTINGS }));
app.patch("/api/settings", async (c) => {
  const body = await c.req.json();
  Object.assign(DEMO_SETTINGS, body);
  return c.json({ success: true, settings: DEMO_SETTINGS });
});

// ══════════════════════════════════════════════════════════════════════════════
// UI — SPA served from static HTML
// ══════════════════════════════════════════════════════════════════════════════

app.get("/", (c) => c.redirect("/app"));
app.get("/app", (c) => c.html(APP_HTML));
app.get("/app/*", (c) => c.html(APP_HTML));

// ══════════════════════════════════════════════════════════════════════════════
// Start
// ══════════════════════════════════════════════════════════════════════════════

const PORT = parseInt(process.env.DEMO_PORT ?? "3000", 10);
serve({ fetch: app.fetch, port: PORT }, () => {
  console.log(`\n  Ping Flow: http://localhost:${PORT}/app`);
  console.log(`  API Health: http://localhost:${PORT}/api/health\n`);
});
