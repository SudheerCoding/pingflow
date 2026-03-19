/**
 * Ping Flow — Bot Commands
 *
 * Registers all slash commands:
 *   /start   — Welcome + onboarding
 *   /help    — Usage guide
 *   /model   — Switch AI model
 *   /think   — Set thinking level
 *   /memory  — View/manage memories
 *   /leads   — View lead pipeline
 *   /stats   — Usage statistics
 *   /settings — User preferences
 *   /new     — Reset conversation
 *
 * @module pingflow/commands
 */

import type { Bot } from "grammy";
import type { PingFlowContext } from "./types.js";
import { getSupabaseAdminClient } from "../supabase/client.js";
import { runLeadGenPipeline } from "./skills/lead-gen.js";
import { sendHeartbeatToSingleUser } from "./services/heartbeat.js";
import { runHealthChecks } from "./services/health.js";
import { getCreditSummary, buildCreditStatusMessage, consumeCredits, hasCredits, CREDIT_COSTS } from "./services/credits.js";
import { runScoutSniperPipeline } from "./skills/lead-gen-skill.js";

export function registerCommands(bot: Bot<PingFlowContext>): void {
  // ── /start ─────────────────────────────────────────────────────────────
  bot.command("start", async (ctx) => {
    const from = ctx.from;
    const name = from?.first_name ?? "there";

    if (ctx.session.onboardingStep === "welcome") {
      // First time: enter onboarding conversation
      await ctx.reply(
        `Welcome to Ping Flow, ${name}! 🚀\n\n` +
          "I'm your AI-powered assistant for managing conversations, capturing leads, " +
          "and building long-term memory.\n\n" +
          "Let's get you set up. Type anything to start chatting, or use /help to see all commands.",
      );
      // Mark onboarding as ready
      ctx.session.onboardingStep = "ready";
      if (ctx.session.userId) {
        const admin = getSupabaseAdminClient();
        await admin
          .from("users")
          .update({ onboarding_step: "ready" })
          .eq("id", ctx.session.userId);
      }
      return;
    }

    await ctx.reply(
      `Hey ${name}! 👋\n\n` +
        "I'm ready to help. Just send me a message, or use /help to see what I can do.",
    );
  });

  // ── /help ──────────────────────────────────────────────────────────────
  bot.command("help", async (ctx) => {
    await ctx.reply(
      "📖 *Ping Flow Commands*\n\n" +
        "*Chat & AI*\n" +
        "/start — Welcome & setup\n" +
        "/help — This help message\n" +
        "/model — Switch AI model\n" +
        "/think — Set thinking level (off/low/medium/high)\n" +
        "/new — Start a fresh conversation\n\n" +
        "*Memory & Knowledge*\n" +
        "/memory — View your stored memories\n" +
        "/remember <text> — Store a memory manually\n\n" +
        "*Lead Pipeline*\n" +
        "/leads — View your lead pipeline\n" +
        "/scan — Scan for new lead signals\n\n" +
        "*Dashboard*\n" +
        "/heartbeat — Get your daily briefing now\n" +
        "/status — System health check\n" +
        "/stats — Usage statistics\n" +
        "/settings — Your preferences\n\n" +
        "💡 Just send any message to chat with AI!\n" +
        "💡 Reply *GO* to approve a lead outreach, *SKIP* to dismiss.",
      { parse_mode: "Markdown" },
    );
  });

  // ── /model ─────────────────────────────────────────────────────────────
  bot.command("model", async (ctx) => {
    const models = [
      { key: "claude-sonnet", label: "Claude Sonnet 4 (fast, smart)" },
      { key: "claude-opus", label: "Claude Opus 4 (most capable)" },
      { key: "gpt-4o", label: "GPT-4o (OpenAI)" },
      { key: "gemini-pro", label: "Gemini 2.5 Pro (Google)" },
    ];

    const current = ctx.session.model ?? "claude-sonnet";
    const lines = models.map(
      (m) => `${m.key === current ? "✅" : "◻️"} \`${m.key}\` — ${m.label}`,
    );

    await ctx.reply(
      `🤖 *Current Model:* \`${current}\`\n\n${lines.join("\n")}\n\nUsage: /model <name>`,
      { parse_mode: "Markdown" },
    );
  });

  // ── /think ─────────────────────────────────────────────────────────────
  bot.command("think", async (ctx) => {
    const levels = ["off", "low", "medium", "high", "xhigh"] as const;
    const arg = ctx.match?.trim().toLowerCase();

    if (arg && levels.includes(arg as (typeof levels)[number])) {
      ctx.session.thinkingLevel = arg;
      if (ctx.session.userId) {
        const admin = getSupabaseAdminClient();
        await admin
          .from("user_settings")
          .update({ default_thinking_level: arg })
          .eq("user_id", ctx.session.userId);
      }
      await ctx.reply(`Thinking level set to: *${arg}*`, { parse_mode: "Markdown" });
      return;
    }

    const current = ctx.session.thinkingLevel ?? "medium";
    await ctx.reply(
      `🧠 *Thinking Level:* \`${current}\`\n\n` +
        "Options: off, low, medium, high, xhigh\n" +
        "Usage: /think <level>",
      { parse_mode: "Markdown" },
    );
  });

  // ── /memory ────────────────────────────────────────────────────────────
  bot.command("memory", async (ctx) => {
    if (!ctx.session.userId) {
      await ctx.reply("Please /start first to set up your account.");
      return;
    }

    const admin = getSupabaseAdminClient();
    const { data: memories, error } = await admin
      .from("memory")
      .select("content, memory_type, importance, created_at")
      .eq("user_id", ctx.session.userId)
      .eq("is_active", true)
      .order("importance", { ascending: false })
      .limit(10);

    if (error || !memories?.length) {
      await ctx.reply(
        "🧠 No memories stored yet.\n\nI'll automatically remember important facts from our conversations, " +
          "or you can use /remember <text> to store something manually.",
      );
      return;
    }

    const lines = memories.map((m, i) => {
      const icon =
        m.memory_type === "preference" ? "⭐" : m.memory_type === "fact" ? "📌" : "💭";
      return `${i + 1}. ${icon} ${m.content}`;
    });

    await ctx.reply(`🧠 *Your Memories* (${memories.length} shown)\n\n${lines.join("\n")}`, {
      parse_mode: "Markdown",
    });
  });

  // ── /remember ──────────────────────────────────────────────────────────
  bot.command("remember", async (ctx) => {
    const text = ctx.match?.trim();
    if (!text) {
      await ctx.reply("Usage: /remember <something to remember>");
      return;
    }
    if (!ctx.session.userId) {
      await ctx.reply("Please /start first.");
      return;
    }

    const admin = getSupabaseAdminClient();
    await admin.from("memory").insert({
      user_id: ctx.session.userId,
      content: text,
      memory_type: "fact",
      source: "user_explicit",
      importance: 7,
    });

    await ctx.reply("✅ Remembered!");
  });

  // ── /leads ─────────────────────────────────────────────────────────────
  bot.command("leads", async (ctx) => {
    if (!ctx.session.userId) {
      await ctx.reply("Please /start first.");
      return;
    }

    const admin = getSupabaseAdminClient();
    const { data: leads } = await admin
      .from("leads")
      .select("contact_name, status, score, summary, created_at")
      .eq("user_id", ctx.session.userId)
      .not("status", "in", '("won","lost","archived")')
      .order("score", { ascending: false })
      .limit(10);

    if (!leads?.length) {
      await ctx.reply(
        "📊 No active leads yet.\n\nI'll automatically capture leads when I detect interest signals in conversations.",
      );
      return;
    }

    const statusIcons: Record<string, string> = {
      new: "🆕",
      contacted: "📞",
      qualified: "⭐",
      proposal_sent: "📧",
    };

    const lines = leads.map((l, i) => {
      const icon = statusIcons[l.status] ?? "📋";
      return `${i + 1}. ${icon} *${l.contact_name}* — ${l.summary ?? "No summary"} (${l.score}/100)`;
    });

    await ctx.reply(`📊 *Active Leads* (${leads.length})\n\n${lines.join("\n")}`, {
      parse_mode: "Markdown",
    });
  });

  // ── /stats ─────────────────────────────────────────────────────────────
  bot.command("stats", async (ctx) => {
    if (!ctx.session.userId) {
      await ctx.reply("Please /start first.");
      return;
    }

    const admin = getSupabaseAdminClient();
    const { data: user } = await admin
      .from("users")
      .select("total_messages, total_tokens_used, total_cost_usd, subscription_tier, created_at")
      .eq("id", ctx.session.userId)
      .single();

    if (!user) {
      await ctx.reply("Could not load stats. Please try again.");
      return;
    }

    const memberSince = new Date(user.created_at).toLocaleDateString("en-US", {
      month: "short",
      year: "numeric",
    });

    await ctx.reply(
      `📈 *Your Stats*\n\n` +
        `Plan: ${user.subscription_tier}\n` +
        `Messages: ${user.total_messages.toLocaleString()}\n` +
        `Tokens used: ${user.total_tokens_used.toLocaleString()}\n` +
        `Cost: $${Number(user.total_cost_usd).toFixed(2)}\n` +
        `Member since: ${memberSince}`,
      { parse_mode: "Markdown" },
    );
  });

  // ── /settings ──────────────────────────────────────────────────────────
  bot.command("settings", async (ctx) => {
    if (!ctx.session.userId) {
      await ctx.reply("Please /start first.");
      return;
    }

    const admin = getSupabaseAdminClient();
    const { data: settings } = await admin
      .from("user_settings")
      .select("*")
      .eq("user_id", ctx.session.userId)
      .single();

    if (!settings) {
      await ctx.reply("Could not load settings.");
      return;
    }

    await ctx.reply(
      `⚙️ *Your Settings*\n\n` +
        `Model: \`${settings.default_model ?? "claude-sonnet"}\`\n` +
        `Thinking: \`${settings.default_thinking_level ?? "medium"}\`\n` +
        `Daily limit: ${settings.daily_message_limit ?? 100} messages\n` +
        `Monthly budget: $${settings.monthly_cost_limit_usd ?? 50}\n\n` +
        `Use /model and /think to change AI settings.`,
      { parse_mode: "Markdown" },
    );
  });

  // ── /new ───────────────────────────────────────────────────────────────
  bot.command("new", async (ctx) => {
    ctx.session.sessionId = null;
    ctx.session.messageCount = 0;
    await ctx.reply("🔄 Conversation reset. Send a message to start fresh.");
  });

  // ============================================================================
  // Sprint 2 Commands
  // ============================================================================

  // ── /scan ──────────────────────────────────────────────────────────────
  bot.command("scan", async (ctx) => {
    if (!ctx.session.userId) {
      await ctx.reply("Please /start first.");
      return;
    }

    const chatId = ctx.chat?.id;
    if (!chatId) {
      await ctx.reply("Could not determine chat ID.");
      return;
    }

    await ctx.reply("🔍 Scanning for lead signals...");

    try {
      const result = await runLeadGenPipeline(
        bot,
        ctx.session.userId,
        chatId,
        { limit: 3 },
      );

      if (result.created === 0) {
        await ctx.reply("No new leads found in this scan. I'll keep looking!");
      } else {
        await ctx.reply(
          `✅ Scan complete! Found ${result.created} lead${result.created > 1 ? "s" : ""}. ` +
            `Check the notifications above and reply *GO* to send outreach.`,
          { parse_mode: "Markdown" },
        );
      }
    } catch (err) {
      console.error("[PingFlow] /scan error:", err);
      await ctx.reply("❌ Scan failed. Please try again.");
    }
  });

  // ── /heartbeat ─────────────────────────────────────────────────────────
  bot.command("heartbeat", async (ctx) => {
    if (!ctx.session.userId) {
      await ctx.reply("Please /start first.");
      return;
    }

    const chatId = ctx.chat?.id;
    if (!chatId) {
      await ctx.reply("Could not determine chat ID.");
      return;
    }

    await ctx.reply("❤️ Generating your daily briefing...");

    try {
      const success = await sendHeartbeatToSingleUser(
        bot,
        ctx.session.userId,
        chatId,
        { runLeadGenScan: false },
      );

      if (!success) {
        await ctx.reply("❌ Could not generate heartbeat. Please try again.");
      }
    } catch (err) {
      console.error("[PingFlow] /heartbeat error:", err);
      await ctx.reply("❌ Heartbeat generation failed. Please try again.");
    }
  });

  // ── /credits (Sprint 3) ─────────────────────────────────────────────
  bot.command("credits", async (ctx) => {
    if (!ctx.session.userId) {
      await ctx.reply("Please /start first.");
      return;
    }

    const summary = await getCreditSummary(ctx.session.userId);
    const message = buildCreditStatusMessage(summary);

    await ctx.reply(message, { parse_mode: "Markdown" }).catch(() => {
      const plain = `Credits: ${summary.balance}/${summary.monthlyQuota} (${summary.tier})\n` +
        `Usage: ${summary.usagePercent}%\n` +
        `Resets in ${summary.daysRemaining} days`;
      return ctx.reply(plain);
    });
  });

  // ── /scout (Sprint 3 — real Scout-Sniper scan) ────────────────────
  bot.command("scout", async (ctx) => {
    if (!ctx.session.userId) {
      await ctx.reply("Please /start first.");
      return;
    }

    const chatId = ctx.chat?.id;
    if (!chatId) {
      await ctx.reply("Could not determine chat ID.");
      return;
    }

    // Check credits
    const canScan = await hasCredits(ctx.session.userId, CREDIT_COSTS.leadScan);
    if (!canScan) {
      const summary = await getCreditSummary(ctx.session.userId);
      await ctx.reply(
        `❌ Not enough credits for a scout scan.\n\n` +
        `You have ${summary.balance}/${summary.monthlyQuota} credits remaining.\n` +
        `A scan costs ${CREDIT_COSTS.leadScan} credit.\n\n` +
        `Upgrade to Pro ($49/mo) for 600 credits/month.`,
      );
      return;
    }

    await ctx.reply("🔍 Running Scout-Sniper scan...\n(Checking LinkedIn, Reddit, X/Twitter, HN)");

    try {
      // Consume credit
      await consumeCredits(
        ctx.session.userId,
        CREDIT_COSTS.leadScan,
        "Scout-Sniper scan via /scout",
        "scout_scan",
      );

      const result = await runScoutSniperPipeline(
        bot,
        ctx.session.userId,
        chatId,
        { limit: 10, notifyThreshold: 85 },
      );

      await ctx.reply(
        `✅ Scout-Sniper scan complete!\n\n` +
        `📡 Discovered: ${result.discovered} signals\n` +
        `🔬 Analyzed (L1): ${result.analyzed}\n` +
        `🎯 Qualified: ${result.qualified}\n` +
        `📱 Notified (score > 85): ${result.notified}\n\n` +
        `💰 AI cost: $${result.costTracker.totalCostUsd.toFixed(4)}` +
        (result.costTracker.l1CacheHits > 0
          ? ` (${result.costTracker.l1CacheHits + result.costTracker.l2CacheHits} cache hits)`
          : ""),
      );
    } catch (err) {
      console.error("[PingFlow] /scout error:", err);
      await ctx.reply("❌ Scout scan failed. Please try again.");
    }
  });

  // ── /status ────────────────────────────────────────────────────────────
  bot.command("status", async (ctx) => {
    await ctx.reply("📊 Running health checks...");

    try {
      const result = await runHealthChecks(bot);

      const statusIcon = result.status === "healthy" ? "✅" : result.status === "degraded" ? "⚠️" : "❌";
      const checkLines = Object.entries(result.checks).map(([name, check]) => {
        const icon = check.ok ? "✅" : "❌";
        return `  ${icon} *${name}*: ${check.message} (${check.latencyMs}ms)`;
      });

      const uptimeH = Math.floor(result.uptime / 3600);
      const uptimeM = Math.floor((result.uptime % 3600) / 60);

      await ctx.reply(
        `${statusIcon} *System Status: ${result.status.toUpperCase()}*\n\n` +
          `${checkLines.join("\n")}\n\n` +
          `⏱ Uptime: ${uptimeH}h ${uptimeM}m\n` +
          `📅 Checked: ${result.timestamp}`,
        { parse_mode: "Markdown" },
      ).catch(() => {
        const plain = `System Status: ${result.status}\n\n` +
          Object.entries(result.checks).map(([name, check]) => {
            return `  ${check.ok ? "OK" : "FAIL"} ${name}: ${check.message}`;
          }).join("\n");
        return ctx.reply(plain);
      });
    } catch (err) {
      console.error("[PingFlow] /status error:", err);
      await ctx.reply("❌ Health check failed. Please try again.");
    }
  });
}
