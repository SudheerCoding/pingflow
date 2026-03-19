/**
 * Ping Flow — Proactive Heartbeat Service
 *
 * A background cron job that runs daily at 9:00 AM (user's timezone).
 * Sends a proactive Telegram summary containing:
 *
 *   1. Top 3 active leads from the pipeline (by score)
 *   2. Most important memory from the previous day
 *   3. Leads needing follow-up today
 *   4. Optional: lead-gen signal scan results
 *
 * Architecture:
 *   - Uses `croner` (already in project deps) for cron scheduling
 *   - One cron per-process; iterates all active users at trigger time
 *   - Respects user timezone from `users.timezone` column
 *   - Sends via `bot.api.sendMessage()` to the user's Telegram chat
 *
 * Usage:
 *   import { startHeartbeat, stopHeartbeat } from "./services/heartbeat.js";
 *   const job = startHeartbeat(bot);
 *   // on shutdown:
 *   stopHeartbeat(job);
 *
 * @module pingflow/services/heartbeat
 */

import { Cron } from "croner";
import type { Bot } from "grammy";
import type { PingFlowContext } from "../types.js";
import { getSupabaseAdminClient } from "../../supabase/client.js";
import { runLeadGenPipeline } from "../skills/lead-gen.js";
import { hasCredits, consumeCredits, getCreditSummary, buildCreditStatusMessage, getTierFeatures, CREDIT_COSTS } from "./credits.js";

// ============================================================================
// Types
// ============================================================================

export interface HeartbeatConfig {
  /** Cron expression for heartbeat schedule. Default: "0 9 * * *" (9 AM daily) */
  cronExpr: string;
  /** Timezone for the cron schedule. Default: "UTC" */
  timezone: string;
  /** Whether to run lead-gen scan during heartbeat. Default: true */
  runLeadGenScan: boolean;
  /** Maximum number of users to process per heartbeat tick. Default: 100 */
  batchSize: number;
  /** Admin Telegram ID for error alerts (optional) */
  adminTelegramId?: number;
}

interface UserForHeartbeat {
  id: string;
  telegramUserId: number;
  telegramFirstName: string | null;
  timezone: string;
  subscriptionTier: string;
}

interface LeadSummary {
  contactName: string;
  company: string | null;
  score: number | null;
  status: string;
  summary: string | null;
  needsFollowup: boolean;
}

interface MemorySummary {
  content: string;
  memoryType: string;
  importance: number;
}

// ============================================================================
// Default Configuration
// ============================================================================

const DEFAULT_CONFIG: HeartbeatConfig = {
  cronExpr: "0 9 * * *",  // 9:00 AM daily
  timezone: "UTC",
  runLeadGenScan: true,
  batchSize: 100,
};

// ============================================================================
// Heartbeat Core Logic
// ============================================================================

/**
 * Get all active users who should receive a heartbeat.
 * Filters: not blocked, has telegram_user_id, was active in last 30 days.
 */
async function getActiveUsers(batchSize: number): Promise<UserForHeartbeat[]> {
  const admin = getSupabaseAdminClient();
  const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();

  const { data: users, error } = await admin
    .from("users")
    .select("id, telegram_user_id, telegram_first_name, timezone, subscription_tier")
    .eq("is_bot_blocked", false)
    .not("telegram_user_id", "is", null)
    .gte("last_active_at", thirtyDaysAgo)
    .order("last_active_at", { ascending: false })
    .limit(batchSize);

  if (error) {
    console.error("[Heartbeat] Failed to fetch active users:", error.message);
    return [];
  }

  return (users ?? [])
    .filter((u) => u.telegram_user_id !== null)
    .map((u) => ({
      id: u.id,
      telegramUserId: u.telegram_user_id!,
      telegramFirstName: u.telegram_first_name,
      timezone: u.timezone ?? "UTC",
      subscriptionTier: u.subscription_tier ?? "free",
    }));
}

/**
 * Get top 3 active leads for a user (by score descending).
 */
async function getTopLeads(userId: string): Promise<LeadSummary[]> {
  const admin = getSupabaseAdminClient();
  const now = new Date().toISOString();

  const { data: leads, error } = await admin
    .from("leads")
    .select("contact_name, contact_company, score, status, summary, next_followup_at")
    .eq("user_id", userId)
    .not("status", "in", '("won","lost","archived")')
    .order("score", { ascending: false })
    .limit(3);

  if (error || !leads) return [];

  return leads.map((l) => ({
    contactName: l.contact_name,
    company: l.contact_company,
    score: l.score,
    status: l.status,
    summary: l.summary,
    needsFollowup: l.next_followup_at != null && l.next_followup_at <= now,
  }));
}

/**
 * Get the most important memory from the previous day.
 */
async function getYesterdayTopMemory(userId: string): Promise<MemorySummary | null> {
  const admin = getSupabaseAdminClient();

  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  const yesterdayStart = new Date(yesterday.getFullYear(), yesterday.getMonth(), yesterday.getDate()).toISOString();
  const yesterdayEnd = new Date(yesterday.getFullYear(), yesterday.getMonth(), yesterday.getDate() + 1).toISOString();

  const { data: memory, error } = await admin
    .from("memory")
    .select("content, memory_type, importance")
    .eq("user_id", userId)
    .eq("is_active", true)
    .gte("created_at", yesterdayStart)
    .lt("created_at", yesterdayEnd)
    .order("importance", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error || !memory) return null;

  return {
    content: memory.content,
    memoryType: memory.memory_type,
    importance: memory.importance,
  };
}

/**
 * Get leads that need follow-up today.
 */
async function getFollowupDueLeads(userId: string): Promise<LeadSummary[]> {
  const admin = getSupabaseAdminClient();
  const now = new Date().toISOString();

  const { data: leads, error } = await admin
    .from("leads")
    .select("contact_name, contact_company, score, status, summary, next_followup_at")
    .eq("user_id", userId)
    .eq("status", "contacted")
    .lte("next_followup_at", now)
    .order("next_followup_at", { ascending: true })
    .limit(5);

  if (error || !leads) return [];

  return leads.map((l) => ({
    contactName: l.contact_name,
    company: l.contact_company,
    score: l.score,
    status: l.status,
    summary: l.summary,
    needsFollowup: true,
  }));
}

// ============================================================================
// Message Formatting
// ============================================================================

/**
 * Build the daily heartbeat message.
 */
function buildHeartbeatMessage(
  userName: string | null,
  topLeads: LeadSummary[],
  yesterdayMemory: MemorySummary | null,
  followupLeads: LeadSummary[],
  leadsGenerated: number,
  creditSummary?: { balance: number; monthlyQuota: number; tier: string; usagePercent: number; daysRemaining: number },
): string {
  const greeting = userName ? `Good morning, ${userName}!` : "Good morning!";
  const dateStr = new Date().toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
  });

  const sections: string[] = [];

  // Header
  sections.push(`☀️ *${greeting}*\nHere's your daily Ping Flow briefing for ${dateStr}.\n`);

  // Top Leads Section
  if (topLeads.length > 0) {
    const statusIcons: Record<string, string> = {
      new: "🆕",
      contacted: "📞",
      qualified: "⭐",
      proposal_sent: "📧",
    };

    const leadLines = topLeads.map((l, i) => {
      const icon = statusIcons[l.status] ?? "📋";
      const followup = l.needsFollowup ? " ⚠️" : "";
      return `  ${i + 1}. ${icon} *${escapeMarkdown(l.contactName)}*${l.company ? ` (${escapeMarkdown(l.company)})` : ""} — ${l.score ?? 0}/100${followup}`;
    });

    sections.push(`📊 *Top Leads*\n${leadLines.join("\n")}`);
  } else {
    sections.push("📊 *Top Leads*\n  No active leads yet. I'll keep scanning for opportunities.");
  }

  // Follow-up Alerts
  if (followupLeads.length > 0) {
    const followupLines = followupLeads.map(
      (l) => `  ⚠️ *${escapeMarkdown(l.contactName)}* — follow\\-up overdue`,
    );
    sections.push(`📅 *Follow\\-ups Due Today*\n${followupLines.join("\n")}`);
  }

  // Yesterday's Memory
  if (yesterdayMemory) {
    const typeIcons: Record<string, string> = {
      fact: "📌",
      preference: "⭐",
      instruction: "📋",
      summary: "📝",
      context: "🔍",
      relationship: "🤝",
      feedback: "💬",
    };
    const icon = typeIcons[yesterdayMemory.memoryType] ?? "🧠";
    sections.push(
      `🧠 *Yesterday's Key Insight*\n  ${icon} _"${escapeMarkdown(yesterdayMemory.content.slice(0, 150))}${yesterdayMemory.content.length > 150 ? "..." : ""}"_\n  Importance: ${"⭐".repeat(Math.min(5, Math.ceil(yesterdayMemory.importance / 2)))}`,
    );
  }

  // New Leads from Scan
  if (leadsGenerated > 0) {
    sections.push(`🔔 *New Signals*\n  Found ${leadsGenerated} new lead${leadsGenerated > 1 ? "s" : ""} from today's scan. Check above for details.`);
  }

  // Credit Balance (Sprint 3)
  if (creditSummary) {
    const used = creditSummary.monthlyQuota - creditSummary.balance;
    const pct = creditSummary.usagePercent;
    const filled = Math.round(pct / 10);
    const empty = 10 - filled;
    const gauge = "█".repeat(filled) + "░".repeat(empty);
    sections.push(
      `💳 *Credits*\n  \`${gauge}\` ${pct}% used\n  ${creditSummary.balance}/${creditSummary.monthlyQuota} remaining · Resets in ${creditSummary.daysRemaining}d`,
    );
  }

  // Footer
  sections.push(
    `\n💡 _Use /leads to see your full pipeline, or /memory to review all stored knowledge._`,
  );

  return sections.join("\n\n");
}

// ============================================================================
// Send Heartbeat to a Single User
// ============================================================================

/**
 * Execute the heartbeat for a single user.
 */
async function sendHeartbeatToUser(
  bot: Bot<PingFlowContext>,
  user: UserForHeartbeat,
  runLeadGenScan: boolean,
): Promise<boolean> {
  try {
    console.log(`[Heartbeat] Processing user ${user.id.slice(0, 8)} (@tg:${user.telegramUserId}) tier=${user.subscriptionTier}`);

    // ── Sprint 3: PRO gating — free users don't get proactive heartbeats ──
    const tierFeatures = getTierFeatures(user.subscriptionTier);
    if (!tierFeatures.features.proactiveHeartbeat) {
      console.log(`[Heartbeat] Skipping free user ${user.id.slice(0, 8)} (proactive heartbeat is PRO only)`);
      return false;
    }

    // ── Sprint 3: Check credits before consuming ──
    const hasSufficientCredits = await hasCredits(user.id, CREDIT_COSTS.heartbeat);
    if (!hasSufficientCredits) {
      console.log(`[Heartbeat] Skipping user ${user.id.slice(0, 8)} — insufficient credits`);
      return false;
    }

    // Consume credits for the heartbeat
    const consumeResult = await consumeCredits(
      user.id,
      CREDIT_COSTS.heartbeat,
      "Daily heartbeat briefing",
      "heartbeat",
    );
    if (!consumeResult.success) {
      console.log(`[Heartbeat] Credit consumption failed for ${user.id.slice(0, 8)}: ${consumeResult.error}`);
      return false;
    }

    // 1. Run lead-gen scan (optionally)
    let leadsGenerated = 0;
    if (runLeadGenScan) {
      try {
        const result = await runLeadGenPipeline(
          bot,
          user.id,
          user.telegramUserId,
          { limit: 3 },
        );
        leadsGenerated = result.created;
      } catch (err) {
        console.error(`[Heartbeat] Lead-gen scan failed for ${user.id.slice(0, 8)}:`, err);
      }
    }

    // 2. Gather data
    const [topLeads, yesterdayMemory, followupLeads, creditSummary] = await Promise.all([
      getTopLeads(user.id),
      getYesterdayTopMemory(user.id),
      getFollowupDueLeads(user.id),
      getCreditSummary(user.id),
    ]);

    // 3. Build and send message
    const message = buildHeartbeatMessage(
      user.telegramFirstName,
      topLeads,
      yesterdayMemory,
      followupLeads,
      leadsGenerated,
      creditSummary,
    );

    await bot.api.sendMessage(user.telegramUserId, message, {
      parse_mode: "MarkdownV2",
    }).catch(async () => {
      // Fallback: send without markdown if parsing fails
      const plainMessage = message.replace(/[_*\[\]()~`>#+\-=|{}.!\\]/g, "");
      await bot.api.sendMessage(user.telegramUserId, plainMessage);
    });

    // 4. Update last_active_at
    const admin = getSupabaseAdminClient();
    await admin
      .from("users")
      .update({ last_active_at: new Date().toISOString() })
      .eq("id", user.id);

    console.log(`[Heartbeat] Sent to ${user.telegramFirstName ?? user.telegramUserId}`);
    return true;
  } catch (err) {
    console.error(`[Heartbeat] Failed for user ${user.id.slice(0, 8)}:`, err);

    // If the user blocked the bot, mark them
    const errorStr = String(err);
    if (errorStr.includes("bot was blocked") || errorStr.includes("user is deactivated")) {
      const admin = getSupabaseAdminClient();
      await admin
        .from("users")
        .update({ is_bot_blocked: true })
        .eq("id", user.id);
      console.log(`[Heartbeat] Marked user ${user.id.slice(0, 8)} as bot_blocked`);
    }

    return false;
  }
}

// ============================================================================
// Heartbeat Runner (Cron)
// ============================================================================

/**
 * Execute a single heartbeat tick — sends to all eligible users.
 */
async function runHeartbeatTick(
  bot: Bot<PingFlowContext>,
  config: HeartbeatConfig,
): Promise<{ sent: number; failed: number; total: number }> {
  console.log("[Heartbeat] ⏰ Tick started at", new Date().toISOString());

  const users = await getActiveUsers(config.batchSize);
  console.log(`[Heartbeat] Found ${users.length} active users`);

  let sent = 0;
  let failed = 0;

  for (const user of users) {
    const success = await sendHeartbeatToUser(bot, user, config.runLeadGenScan);
    if (success) sent++;
    else failed++;

    // Throttle: 200ms between users to stay under Telegram rate limits
    if (users.indexOf(user) < users.length - 1) {
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  const result = { sent, failed, total: users.length };
  console.log(`[Heartbeat] ✅ Tick complete: ${sent} sent, ${failed} failed, ${users.length} total`);
  return result;
}

// ============================================================================
// Public API: Start / Stop
// ============================================================================

/**
 * Start the proactive heartbeat cron job.
 *
 * Returns the Cron instance for lifecycle management.
 *
 * @param bot - The grammY bot instance (used to send TG messages)
 * @param config - Optional heartbeat configuration overrides
 */
export function startHeartbeat(
  bot: Bot<PingFlowContext>,
  config?: Partial<HeartbeatConfig>,
): Cron {
  const cfg: HeartbeatConfig = { ...DEFAULT_CONFIG, ...config };

  console.log(`[Heartbeat] Starting cron: "${cfg.cronExpr}" (tz: ${cfg.timezone})`);
  console.log(`[Heartbeat] Lead-gen scan: ${cfg.runLeadGenScan ? "enabled" : "disabled"}`);

  const job = new Cron(cfg.cronExpr, {
    timezone: cfg.timezone,
    catch: (err) => {
      console.error("[Heartbeat] Cron error:", err);
      // Alert admin if configured
      if (cfg.adminTelegramId) {
        bot.api
          .sendMessage(
            cfg.adminTelegramId,
            `🚨 *Heartbeat Error*\n\n\`${String(err).slice(0, 200)}\``,
            { parse_mode: "Markdown" },
          )
          .catch(() => {});
      }
    },
  }, async () => {
    try {
      await runHeartbeatTick(bot, cfg);
    } catch (err) {
      console.error("[Heartbeat] Tick failed:", err);
    }
  });

  const nextRun = job.nextRun();
  console.log(`[Heartbeat] Next run: ${nextRun?.toISOString() ?? "unknown"}`);

  return job;
}

/**
 * Stop the heartbeat cron job gracefully.
 */
export function stopHeartbeat(job: Cron | null): void {
  if (job) {
    job.stop();
    console.log("[Heartbeat] Cron stopped");
  }
}

/**
 * Manually trigger a heartbeat tick (for testing or /heartbeat command).
 */
export async function triggerHeartbeatNow(
  bot: Bot<PingFlowContext>,
  config?: Partial<HeartbeatConfig>,
): Promise<{ sent: number; failed: number; total: number }> {
  const cfg: HeartbeatConfig = { ...DEFAULT_CONFIG, ...config };
  return runHeartbeatTick(bot, cfg);
}

/**
 * Send heartbeat to a specific user (for testing or on-demand).
 */
export async function sendHeartbeatToSingleUser(
  bot: Bot<PingFlowContext>,
  userId: string,
  telegramChatId: number,
  options?: { runLeadGenScan?: boolean },
): Promise<boolean> {
  const admin = getSupabaseAdminClient();
  const { data: user } = await admin
    .from("users")
    .select("id, telegram_user_id, telegram_first_name, timezone, subscription_tier")
    .eq("id", userId)
    .single();

  if (!user || !user.telegram_user_id) return false;

  return sendHeartbeatToUser(
    bot,
    {
      id: user.id,
      telegramUserId: user.telegram_user_id,
      telegramFirstName: user.telegram_first_name,
      timezone: user.timezone ?? "UTC",
      subscriptionTier: user.subscription_tier ?? "free",
    },
    options?.runLeadGenScan ?? true,
  );
}

// ============================================================================
// Helpers
// ============================================================================

function escapeMarkdown(text: string): string {
  return text.replace(/([_*\[\]()~`>#+\-=|{}.!])/g, "\\$1");
}
