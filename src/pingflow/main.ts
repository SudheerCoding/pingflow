/**
 * Ping Flow — Main Entrypoint
 *
 * Starts the Telegram bot with either:
 *   - Long polling (development)
 *   - Webhook (production)
 *
 * Sprint 2 additions:
 *   - Proactive Heartbeat cron (9 AM daily)
 *   - Self-Healing Health Dashboard (/status endpoint)
 *   - Background health monitor with admin alerts
 *
 * Usage:
 *   # Long polling (dev)
 *   pnpm pingflow:dev
 *
 *   # Webhook (prod)
 *   PINGFLOW_WEBHOOK_URL=https://example.com/webhook pnpm pingflow:start
 *
 * @module pingflow/main
 */

import { webhookCallback } from "grammy";
import { createServer } from "node:http";
import { createPingFlowBot } from "./bot.js";
import type { PingFlowBotConfig } from "./types.js";
import { startHeartbeat, stopHeartbeat } from "./services/heartbeat.js";
import {
  createHealthHandler,
  startHealthMonitor,
  stopHealthMonitor,
  setHeartbeatRef,
} from "./services/health.js";
import { createPingFlowAPI } from "./api/routes.js";
import type { Cron } from "croner";

// ============================================================================
// Environment Helpers
// ============================================================================

function getEnv(key: string, required = true): string {
  const value = process.env[key];
  if (!value && required) {
    console.error(`Missing required environment variable: ${key}`);
    process.exit(1);
  }
  return value ?? "";
}

function loadConfig(): PingFlowBotConfig {
  return {
    token: getEnv("TELEGRAM_BOT_TOKEN"),
    supabaseUrl: getEnv("SUPABASE_URL"),
    supabaseAnonKey: getEnv("SUPABASE_ANON_KEY"),
    supabaseServiceRoleKey: getEnv("SUPABASE_SERVICE_ROLE_KEY"),
    anthropicApiKey: getEnv("ANTHROPIC_API_KEY"),
    webhookUrl: process.env.PINGFLOW_WEBHOOK_URL,
    webhookSecret: process.env.PINGFLOW_WEBHOOK_SECRET,
    webhookPort: process.env.PINGFLOW_WEBHOOK_PORT
      ? parseInt(process.env.PINGFLOW_WEBHOOK_PORT, 10)
      : 8787,
    defaultModel: process.env.PINGFLOW_DEFAULT_MODEL ?? "anthropic/claude-sonnet-4-20250514",
    defaultThinkingLevel: process.env.PINGFLOW_DEFAULT_THINKING_LEVEL ?? "medium",
    dailyMessageLimit: process.env.PINGFLOW_DAILY_MESSAGE_LIMIT
      ? parseInt(process.env.PINGFLOW_DAILY_MESSAGE_LIMIT, 10)
      : 100,
  };
}

// ============================================================================
// Sprint 2 Service Config Loaders
// ============================================================================

function loadHeartbeatConfig() {
  return {
    cronExpr: process.env.PINGFLOW_HEARTBEAT_CRON ?? "0 9 * * *",
    timezone: process.env.PINGFLOW_HEARTBEAT_TIMEZONE ?? "UTC",
    runLeadGenScan: process.env.PINGFLOW_HEARTBEAT_LEAD_SCAN !== "false",
    batchSize: process.env.PINGFLOW_HEARTBEAT_BATCH_SIZE
      ? parseInt(process.env.PINGFLOW_HEARTBEAT_BATCH_SIZE, 10)
      : 100,
    adminTelegramId: process.env.PINGFLOW_ADMIN_TELEGRAM_ID
      ? parseInt(process.env.PINGFLOW_ADMIN_TELEGRAM_ID, 10)
      : undefined,
  };
}

function loadHealthConfig() {
  return {
    checkIntervalMs: process.env.PINGFLOW_HEALTH_CHECK_INTERVAL_MS
      ? parseInt(process.env.PINGFLOW_HEALTH_CHECK_INTERVAL_MS, 10)
      : 300_000, // 5 minutes
    alertCooldownMs: process.env.PINGFLOW_HEALTH_ALERT_COOLDOWN_MS
      ? parseInt(process.env.PINGFLOW_HEALTH_ALERT_COOLDOWN_MS, 10)
      : 900_000, // 15 minutes
    adminTelegramId: process.env.PINGFLOW_ADMIN_TELEGRAM_ID
      ? parseInt(process.env.PINGFLOW_ADMIN_TELEGRAM_ID, 10)
      : undefined,
    healthPort: process.env.PINGFLOW_HEALTH_PORT
      ? parseInt(process.env.PINGFLOW_HEALTH_PORT, 10)
      : undefined,
  };
}

// ============================================================================
// Main
// ============================================================================

async function main() {
  console.log("──────────────────────────────────────────────");
  console.log("  Ping Flow — AI Telegram Assistant");
  console.log("  Sprint 3: Scout-Sniper Engine + Credits");
  console.log("──────────────────────────────────────────────");

  const config = loadConfig();
  const bot = createPingFlowBot(config);

  // Track background services for graceful shutdown
  let heartbeatJob: Cron | null = null;
  let healthMonitorJob: Cron | null = null;

  // Set bot commands in Telegram (visible in the menu)
  await bot.api.setMyCommands([
    { command: "start", description: "Welcome & setup" },
    { command: "help", description: "Show help" },
    { command: "model", description: "Switch AI model" },
    { command: "think", description: "Set thinking level" },
    { command: "memory", description: "View stored memories" },
    { command: "remember", description: "Store a memory" },
    { command: "leads", description: "View lead pipeline" },
    { command: "scan", description: "Scan for new leads (mock)" },
    { command: "scout", description: "Scout-Sniper scan (real)" },
    { command: "credits", description: "View credit balance" },
    { command: "heartbeat", description: "Daily briefing now" },
    { command: "status", description: "System health check" },
    { command: "stats", description: "Usage statistics" },
    { command: "settings", description: "Your preferences" },
    { command: "new", description: "Reset conversation" },
  ]);

  // ── Sprint 2: Start Proactive Heartbeat ──────────────────────────────
  const heartbeatEnabled = process.env.PINGFLOW_HEARTBEAT_ENABLED !== "false";
  if (heartbeatEnabled) {
    const heartbeatConfig = loadHeartbeatConfig();
    heartbeatJob = startHeartbeat(bot, heartbeatConfig);
    setHeartbeatRef(heartbeatJob);
    console.log("[Sprint 2] Heartbeat cron started");
  } else {
    console.log("[Sprint 2] Heartbeat cron disabled (PINGFLOW_HEARTBEAT_ENABLED=false)");
  }

  // ── Sprint 2: Start Health Monitor ───────────────────────────────────
  const healthEnabled = process.env.PINGFLOW_HEALTH_ENABLED !== "false";
  const healthConfig = loadHealthConfig();
  if (healthEnabled) {
    healthMonitorJob = startHealthMonitor({
      bot,
      ...healthConfig,
      expectedWebhookUrl: config.webhookUrl,
    });
    console.log("[Sprint 2] Health monitor started");
  }

  // ── Health handler for HTTP routes ───────────────────────────────────
  const healthHandler = createHealthHandler(bot, config.webhookUrl);

  // ── Sprint 3: Hono API for Bento Command Center ────────────────────
  const api = createPingFlowAPI();

  if (config.webhookUrl) {
    // ── Webhook mode (production) ──────────────────────────────────────
    console.log(`Mode: Webhook`);
    console.log(`URL:  ${config.webhookUrl}`);

    const webhookHandler = webhookCallback(bot, "http", {
      secretToken: config.webhookSecret,
    });

    const port = config.webhookPort ?? 8787;

    const server = createServer(async (req, res) => {
      // Sprint 2: Health dashboard routes (/status, /healthz, /health, /ping)
      const handledByHealth = await healthHandler(req, res);
      if (handledByHealth) return;

      // Webhook POST handler
      if (req.method === "POST") {
        webhookHandler(req, res).catch((err) => {
          console.error("[PingFlow] Webhook handler error:", err);
          if (!res.headersSent) res.writeHead(500);
          res.end();
        });
        return;
      }

      // Fallback 404
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Not found. Try /status for health dashboard.");
    });

    await bot.api.setWebhook(config.webhookUrl, {
      secret_token: config.webhookSecret,
      allowed_updates: ["message", "callback_query", "my_chat_member"],
    });

    await new Promise<void>((resolve) => server.listen(port, "0.0.0.0", resolve));
    console.log(`Webhook server listening on port ${port}`);
    console.log(`Health dashboard: http://0.0.0.0:${port}/status`);

    // Graceful shutdown
    const shutdown = () => {
      console.log("\n[PingFlow] Shutting down...");
      stopHeartbeat(heartbeatJob);
      stopHealthMonitor(healthMonitorJob);
      server.close();
      process.exit(0);
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
  } else {
    // ── Long polling mode (development) ────────────────────────────────
    console.log("Mode: Long Polling (development)");

    // Delete any existing webhook
    await bot.api.deleteWebhook();

    // Sprint 2: Start standalone health HTTP server in dev mode
    const devHealthPort = healthConfig.healthPort ?? 8788;
    const healthServer = createServer(async (req, res) => {
      const handled = await healthHandler(req, res);
      if (!handled) {
        res.writeHead(404, { "Content-Type": "text/plain" });
        res.end("Not found. Try /status for health dashboard.");
      }
    });
    await new Promise<void>((resolve) => healthServer.listen(devHealthPort, "0.0.0.0", resolve));
    console.log(`Health dashboard: http://0.0.0.0:${devHealthPort}/status`);

    console.log("Bot is running! Press Ctrl+C to stop.\n");

    // Graceful shutdown
    const shutdown = () => {
      console.log("\n[PingFlow] Shutting down...");
      stopHeartbeat(heartbeatJob);
      stopHealthMonitor(healthMonitorJob);
      healthServer.close();
      bot.stop();
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);

    // Start polling
    await bot.start({
      allowed_updates: ["message", "callback_query", "my_chat_member"],
      onStart: (botInfo) => {
        console.log(`Logged in as @${botInfo.username} (${botInfo.id})`);
        console.log("Waiting for messages...\n");
      },
    });
  }
}

main().catch((err) => {
  console.error("[PingFlow] Fatal error:", err);
  process.exit(1);
});
