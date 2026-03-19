/**
 * Ping Flow — Lead-Gen Skill (Sprint 2: Mock Data Mode)
 *
 * Generates 3 FAKE business leads every morning (or on-demand via /scan).
 * Each lead produces a Telegram notification:
 *
 *   "I found a lead for Sarah Chen! Reply GO to send this draft."
 *
 * Production mode: Real leads via Firecrawl/Anthropic. Mock data available for testing.
 * Real sources are now live via Scout-Sniper engine (lead-gen-skill.ts).
 *
 * Flow:
 *   1. `generateFakeLeads(3)` — picks 3 unique fake people each time
 *   2. `scoreSignal()` — assigns a 0-100 score (heuristic)
 *   3. `createLeadFromSignal()` — saves to Supabase `leads` table
 *   4. `notifyUserOfLead()` — sends TG message with GO/SKIP/EDIT prompt
 *
 * The "GO" reply is handled by the Draft Approval Loop (approval-loop.ts).
 *
 * @module pingflow/skills/lead-gen
 */

import { getSupabaseAdminClient } from "../../supabase/client.js";
import type { Bot } from "grammy";
import type { PingFlowContext } from "../types.js";

// ============================================================================
// Types
// ============================================================================

export interface Signal {
  /** Unique external ID to prevent duplicate processing */
  externalId: string;
  /** Source channel of the signal */
  source: "twitter" | "linkedin" | "hackernews" | "reddit" | "web_search" | "mock";
  /** Person / company name detected */
  contactName: string;
  /** Company or org association */
  company: string | null;
  /** Short signal text (the mention, post, or query) */
  snippet: string;
  /** What makes this a lead signal */
  intentKeywords: string[];
  /** URL to the original source (if available) */
  sourceUrl: string | null;
  /** ISO timestamp of when the signal was detected */
  detectedAt: string;
}

export interface ScoredSignal extends Signal {
  /** AI-assigned quality score (0-100) */
  score: number;
  /** AI-generated one-liner summary */
  summary: string;
  /** Suggested outreach draft message */
  draftMessage: string;
  /** Suggested priority */
  priority: "low" | "medium" | "high" | "urgent";
}

// ============================================================================
// Fake Lead Data Pool
// ============================================================================
// 15 fake personas so each morning pick of 3 feels different.
// Every field is made up. None of these are real people or companies.

const FAKE_PEOPLE = [
  { first: "Sarah", last: "Chen", company: "TechNova AI", role: "Head of Product" },
  { first: "Marcus", last: "Johnson", company: "GrowthStack", role: "CEO" },
  { first: "Alex", last: "Rivera", company: "IndieFounders Co", role: "Solo Founder" },
  { first: "Priya", last: "Patel", company: "DesignFlow Studio", role: "Creative Director" },
  { first: "David", last: "Kim", company: "NexGen Consulting", role: "Partner" },
  { first: "Emma", last: "Larsson", company: "Nordic SaaS AB", role: "VP Sales" },
  { first: "James", last: "Okafor", company: "PayBridge Africa", role: "CTO" },
  { first: "Sofia", last: "Martinez", company: "Luma Health", role: "Growth Lead" },
  { first: "Ryan", last: "Tanaka", company: "ShipFast Labs", role: "Founder" },
  { first: "Olivia", last: "Dubois", company: "AtelierAI", role: "COO" },
  { first: "Liam", last: "Murphy", company: "CloudPeak Ops", role: "Head of Engineering" },
  { first: "Aisha", last: "Hassan", company: "BrightPath Ed", role: "CEO" },
  { first: "Noah", last: "Weber", company: "Finwise GmbH", role: "Product Manager" },
  { first: "Mia", last: "Chang", company: "Canopy Ventures", role: "Managing Director" },
  { first: "Ethan", last: "Brooks", company: "Relay Robotics", role: "Head of Sales" },
];

const FAKE_SNIPPETS = [
  { text: "Looking for a Telegram bot to handle customer support. Any recommendations?", keywords: ["telegram bot", "customer support"] },
  { text: "We need to automate our lead qualification. Still doing it in spreadsheets.", keywords: ["automate", "lead qualification"] },
  { text: "Best tools for a solo founder to manage a sales pipeline without a bloated CRM?", keywords: ["sales pipeline", "solo founder"] },
  { text: "Is there an AI assistant that works inside Telegram? Need reminders + follow-ups.", keywords: ["AI assistant", "Telegram", "follow-ups"] },
  { text: "Evaluating AI tools for our consulting team. Must integrate with messaging apps.", keywords: ["AI tools", "consulting", "messaging"] },
  { text: "Anyone built a Telegram-based onboarding flow? Looking for ideas.", keywords: ["telegram", "onboarding"] },
  { text: "We're drowning in unqualified leads. Need something smarter than a form.", keywords: ["unqualified leads", "smarter"] },
  { text: "How do other founders track leads without paying for Salesforce?", keywords: ["track leads", "founder"] },
  { text: "Trying to set up automated follow-ups for our sales team. Suggestions?", keywords: ["automated follow-ups", "sales team"] },
  { text: "Just lost a deal because we forgot to follow up. Need a system for this.", keywords: ["lost deal", "follow up", "system"] },
  { text: "Looking for a lightweight CRM that works inside Telegram for my agency.", keywords: ["lightweight CRM", "Telegram", "agency"] },
  { text: "Does anyone use AI to score incoming leads? We get too many to handle manually.", keywords: ["AI", "score leads", "too many"] },
];

// ============================================================================
// Fake Lead Generator
// ============================================================================

/**
 * Generate N unique fake business leads.
 *
 * Each call shuffles the pool and picks fresh combinations so the user
 * sees different names every morning. Uses the day-of-year as a seed
 * offset so the same 3 people don't show up every single day.
 *
 * All leads are clearly marked with source = "mock" and externalId
 * prefix "fake-" so they're easy to filter out later.
 */
export function generateFakeLeads(count: number): Signal[] {
  const now = new Date();
  const ts = now.getTime();

  // Use day-of-year as an offset so different people appear each day
  const dayOfYear = Math.floor(
    (now.getTime() - new Date(now.getFullYear(), 0, 0).getTime()) / 86_400_000,
  );

  // Rotate the people list by day-of-year, then add randomness within
  const people = [...FAKE_PEOPLE];
  const rotated = [
    ...people.slice(dayOfYear % people.length),
    ...people.slice(0, dayOfYear % people.length),
  ];
  // Shuffle within a small window for variety (first count * 2 entries)
  const pool = rotated.slice(0, Math.min(count * 2, rotated.length));
  pool.sort(() => Math.random() - 0.5);

  const snippets = [...FAKE_SNIPPETS].sort(() => Math.random() - 0.5);

  const leads: Signal[] = [];
  for (let i = 0; i < Math.min(count, pool.length); i++) {
    const person = pool[i];
    const snippet = snippets[i % snippets.length];

    leads.push({
      externalId: `fake-${ts}-${i}`,
      source: "mock",
      contactName: `${person.first} ${person.last}`,
      company: person.company,
      snippet: snippet.text,
      intentKeywords: snippet.keywords,
      sourceUrl: null, // fake leads have no real URL
      detectedAt: now.toISOString(),
    });
  }

  return leads;
}

// ============================================================================
// Signal Scanner (public API)
// ============================================================================

/**
 * Scan for lead signals.
 *
 * Sprint 3+: Routes through the real Scout-Sniper pipeline (lead-gen-skill.ts).
 * This function still generates mock data for the fallback pipeline
 * (used by heartbeat in free-tier mode and /scan without API keys).
 */
export async function scanSignals(
  options: {
    limit?: number;
    source?: string;
  } = {},
): Promise<Signal[]> {
  const limit = options.limit ?? 3;
  return generateFakeLeads(limit);
}

// ============================================================================
// Signal Scoring
// ============================================================================

/**
 * Score a signal with a simple heuristic.
 * Sprint 3+ will replace this with an AI-based scorer.
 */
export function scoreSignal(signal: Signal): ScoredSignal {
  let score = 40; // base
  const keywords = signal.intentKeywords.map((k) => k.toLowerCase());

  const highIntent = ["telegram bot", "ai assistant", "automate", "ai tools", "lightweight crm"];
  const mediumIntent = ["sales pipeline", "follow-up", "lead", "crm", "score leads"];

  for (const kw of keywords) {
    if (highIntent.some((hi) => kw.includes(hi))) score += 15;
    if (mediumIntent.some((mi) => kw.includes(mi))) score += 8;
  }
  if (signal.company) score += 10;
  score = Math.min(100, score);

  let priority: "low" | "medium" | "high" | "urgent";
  if (score >= 80) priority = "urgent";
  else if (score >= 65) priority = "high";
  else if (score >= 45) priority = "medium";
  else priority = "low";

  const summary =
    `${signal.contactName}` +
    `${signal.company ? ` (${signal.company})` : ""}` +
    ` — ${signal.snippet.slice(0, 80)}${signal.snippet.length > 80 ? "..." : ""}`;

  const draftMessage = generateDraftMessage(signal);

  return { ...signal, score, summary, draftMessage, priority };
}

/**
 * Generate a personalised outreach draft.
 * Sprint 3+: Use real AI to write this.
 */
function generateDraftMessage(signal: Signal): string {
  const firstName = signal.contactName.split(" ")[0];
  const companyBit = signal.company ? ` at ${signal.company}` : "";

  return (
    `Hi ${firstName}! I noticed you're looking into ${signal.intentKeywords[0]}${companyBit}. ` +
    `I'm building Ping Flow — an AI assistant that lives inside Telegram and helps ` +
    `founders manage leads, follow-ups, and long-term memory automatically. ` +
    `Would love to give you early access. Interested?`
  );
}

// ============================================================================
// Lead Creation from Signal
// ============================================================================

/**
 * Save a scored signal as a lead in Supabase.
 * Returns the new lead's UUID, or null on error.
 */
export async function createLeadFromSignal(
  userId: string,
  signal: ScoredSignal,
  sessionId?: string,
): Promise<string | null> {
  const admin = getSupabaseAdminClient();

  const intentSignal = {
    signal: signal.snippet.slice(0, 200),
    confidence: signal.score / 100,
    detectedAt: signal.detectedAt,
    source: signal.source,
    keywords: signal.intentKeywords,
  };

  const { data: leadId, error } = await admin.rpc("upsert_lead", {
    p_user_id: userId,
    p_contact_name: signal.contactName,
    p_contact_channel: signal.source,
    p_contact_channel_uid: signal.externalId,
    p_source: "api" as const,
    p_summary: signal.summary,
    p_score: signal.score,
    p_session_id: sessionId ?? null,
    p_intent_signal: intentSignal,
  });

  if (error) {
    console.error("[LeadGen] Failed to create lead:", error.message);
    return null;
  }

  // Store the draft in metadata so the approval loop can retrieve it
  if (leadId) {
    await admin
      .from("leads")
      .update({
        metadata: {
          draft_message: signal.draftMessage,
          pending_approval: true,
          source: signal.source,
        },
        priority: signal.priority,
        contact_company: signal.company,
      })
      .eq("id", leadId as string);
  }

  return (leadId as string) ?? null;
}

// ============================================================================
// Telegram Notification
// ============================================================================

/**
 * Send a lead notification to the user.
 *
 * The message the user sees on their phone:
 *
 *   🔔 I found a lead for Sarah Chen!
 *   🏢 TechNova AI · Head of Product
 *   📊 Score: 75/100 · 🟠 HIGH
 *   💬 "Looking for a Telegram bot to handle customer support..."
 *
 *   📝 Draft outreach:
 *   "Hi Sarah! I noticed you're looking into telegram bot..."
 *
 *   ➡️ Reply GO to send this outreach
 *   ➡️ Reply SKIP to dismiss
 *   ➡️ Reply EDIT <your message> to customise
 */
export async function notifyUserOfLead(
  bot: Bot<PingFlowContext>,
  telegramChatId: number,
  signal: ScoredSignal,
  leadId: string,
): Promise<number | null> {
  const priorityIcons: Record<string, string> = {
    low: "🟢 LOW",
    medium: "🟡 MEDIUM",
    high: "🟠 HIGH",
    urgent: "🔴 URGENT",
  };

  const priorityLabel = priorityIcons[signal.priority] ?? "⚪ ?";

  // Build a clean, beginner-friendly message
  const lines: string[] = [
    `🔔 *I found a lead for ${esc(signal.contactName)}\\!*`,
    ``,
    `🏢 ${esc(signal.company ?? "Unknown company")}`,
    `📊 Score: *${signal.score}/100* · ${priorityLabel}`,
    `💬 _"${esc(signal.snippet.slice(0, 140))}${signal.snippet.length > 140 ? "\\.\\.\\." : ""}"_`,
    ``,
    `📝 *Draft outreach:*`,
    `_"${esc(signal.draftMessage.slice(0, 250))}${signal.draftMessage.length > 250 ? "\\.\\.\\." : ""}"_`,
    ``,
    `👇 *What do you want to do?*`,
    `  ➡️ Reply *GO* to send this outreach`,
    `  ➡️ Reply *SKIP* to dismiss`,
    `  ➡️ Reply *EDIT \\<your message\\>* to customise`,
  ];

  const message = lines.join("\n");

  // Inline keyboard buttons for lead actions
  const inlineKeyboard = {
    inline_keyboard: [
      [
        { text: "🚀 GO — Send Outreach", callback_data: `lead:go:${leadId}` },
      ],
      [
        { text: "⏭️ SKIP", callback_data: `lead:skip:${leadId}` },
        { text: "✏️ EDIT", callback_data: `lead:edit:${leadId}` },
      ],
    ],
  };

  try {
    const sent = await bot.api.sendMessage(telegramChatId, message, {
      parse_mode: "MarkdownV2",
      reply_markup: inlineKeyboard,
    }).catch(async () => {
      // Fallback: plain text if MarkdownV2 parsing fails
      const plain =
        `🔔 I found a lead for ${signal.contactName}!\n\n` +
        `🏢 ${signal.company ?? "Unknown"}\n` +
        `📊 Score: ${signal.score}/100 · ${signal.priority.toUpperCase()}\n` +
        `💬 "${signal.snippet.slice(0, 140)}"\n\n` +
        `📝 Draft: "${signal.draftMessage.slice(0, 250)}"\n\n` +
        `👇 What do you want to do?\n` +
        `Reply GO to send · SKIP to dismiss · EDIT <msg> to customise`;
      return bot.api.sendMessage(telegramChatId, plain, {
        reply_markup: inlineKeyboard,
      });
    });

    // Save notification metadata on the lead for the approval loop
    const admin = getSupabaseAdminClient();
    await admin
      .from("leads")
      .update({
        metadata: {
          draft_message: signal.draftMessage,
          pending_approval: true,
          source: signal.source,
          notification_message_id: sent.message_id,
          notification_chat_id: telegramChatId,
        },
      })
      .eq("id", leadId);

    return sent.message_id;
  } catch (err) {
    console.error("[LeadGen] Failed to send notification:", err);
    return null;
  }
}

// ============================================================================
// Full Pipeline: Generate → Score → Create → Notify
// ============================================================================

/**
 * Run the mock lead-gen pipeline for a user.
 *
 * This is the Sprint 2 mock pipeline preserved as a fallback.
 * Production /scan and /scout commands use runScoutSniperPipeline instead.
 *
 * Returns how many were created and notified.
 */
export async function runLeadGenPipeline(
  bot: Bot<PingFlowContext>,
  userId: string,
  telegramChatId: number,
  options: {
    limit?: number;
  } = {},
): Promise<{ created: number; notified: number }> {
  const limit = options.limit ?? 3;
  console.log(`[LeadGen] Running pipeline for user ${userId.slice(0, 8)} — ${limit} FAKE test leads...`);

  // 1. Generate fake leads
  const signals = await scanSignals({ limit });

  if (signals.length === 0) {
    console.log("[LeadGen] No signals generated");
    return { created: 0, notified: 0 };
  }

  let created = 0;
  let notified = 0;

  for (const signal of signals) {
    // 2. Score it
    const scored = scoreSignal(signal);

    // 3. Save to Supabase
    const leadId = await createLeadFromSignal(userId, scored);
    if (!leadId) continue;
    created++;

    // 4. Send "I found a lead for [Name]!" to Telegram
    const msgId = await notifyUserOfLead(bot, telegramChatId, scored, leadId);
    if (msgId) notified++;

    // Small delay between messages to avoid Telegram rate limits
    if (signals.indexOf(signal) < signals.length - 1) {
      await new Promise((r) => setTimeout(r, 500));
    }
  }

  console.log(`[LeadGen] Pipeline done: ${created} created, ${notified} notified`);
  return { created, notified };
}

// ============================================================================
// Helpers
// ============================================================================

/**
 * Escape MarkdownV2 special characters for Telegram.
 */
function esc(text: string): string {
  return text.replace(/([_*\[\]()~`>#+\-=|{}.!\\])/g, "\\$1");
}
