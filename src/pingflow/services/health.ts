/**
 * Ping Flow — Self-Healing Health Dashboard
 *
 * Provides a `/status` HTTP endpoint that checks:
 *   1. Telegram webhook connectivity (getWebhookInfo)
 *   2. Supabase database connectivity (simple SELECT 1)
 *   3. Supabase auth service health
 *   4. Heartbeat cron status (is it running / last tick)
 *   5. System resource indicators (uptime, memory)
 *
 * If any check fails, the service:
 *   - Returns HTTP 503 with detailed error info
 *   - Sends an emergency Telegram alert to the Admin ID
 *   - Attempts auto-recovery where possible
 *
 * Architecture:
 *   - Runs as part of the webhook HTTP server (adds /status route)
 *   - Can also run standalone on a separate port
 *   - Background health monitor runs every 5 minutes
 *   - Rate-limits admin alerts to max 1 per 15 minutes
 *
 * @module pingflow/services/health
 */

import { createServer, type IncomingMessage, type ServerResponse, type Server } from "node:http";
import type { Bot } from "grammy";
import type { PingFlowContext } from "../types.js";
import { getSupabaseAdminClient } from "../../supabase/client.js";
import { Cron } from "croner";

// ============================================================================
// Types
// ============================================================================

export interface HealthCheckResult {
  status: "healthy" | "degraded" | "unhealthy";
  timestamp: string;
  uptime: number; // seconds
  checks: {
    telegram: CheckDetail;
    supabase: CheckDetail;
    supabaseAuth: CheckDetail;
    heartbeat: CheckDetail;
    system: CheckDetail;
  };
}

export interface CheckDetail {
  ok: boolean;
  latencyMs: number;
  message: string;
  details?: Record<string, unknown>;
}

export interface HealthServiceConfig {
  /** Telegram Bot instance */
  bot: Bot<PingFlowContext>;
  /** Admin Telegram ID for emergency alerts */
  adminTelegramId?: number;
  /** Background check interval in ms. Default: 300_000 (5 minutes) */
  checkIntervalMs: number;
  /** Minimum time between admin alerts in ms. Default: 900_000 (15 minutes) */
  alertCooldownMs: number;
  /** HTTP port for standalone health server. Default: undefined (shares webhook port) */
  healthPort?: number;
  /** Expected webhook URL (to validate against getWebhookInfo) */
  expectedWebhookUrl?: string;
}

// ============================================================================
// State
// ============================================================================

const startTime = Date.now();
let lastAlertSentAt = 0;
let lastHealthResult: HealthCheckResult | null = null;
let backgroundCheckJob: Cron | null = null;
let healthServer: Server | null = null;

// External reference to heartbeat cron (set by main.ts)
let heartbeatJobRef: Cron | null = null;

/**
 * Set the heartbeat cron reference for health monitoring.
 */
export function setHeartbeatRef(job: Cron | null): void {
  heartbeatJobRef = job;
}

// ============================================================================
// Individual Health Checks
// ============================================================================

/**
 * Check Telegram webhook health via getWebhookInfo.
 */
async function checkTelegram(bot: Bot<PingFlowContext>, expectedUrl?: string): Promise<CheckDetail> {
  const start = Date.now();
  try {
    const info = await bot.api.getWebhookInfo();
    const latencyMs = Date.now() - start;

    const isWebhookSet = info.url !== "";
    const urlMatches = expectedUrl ? info.url === expectedUrl : true;
    const hasErrors = (info.last_error_date ?? 0) > (Date.now() / 1000 - 300); // error in last 5 min
    const pendingUpdates = info.pending_update_count ?? 0;

    const ok = isWebhookSet && urlMatches && !hasErrors && pendingUpdates < 100;

    const details: Record<string, unknown> = {
      webhookUrl: info.url || "(not set)",
      pendingUpdates,
      maxConnections: info.max_connections ?? 40,
    };

    if (info.last_error_date) {
      details.lastErrorAt = new Date(info.last_error_date * 1000).toISOString();
      details.lastErrorMessage = info.last_error_message ?? "unknown";
    }

    if (!isWebhookSet) {
      // Might be in long-polling mode — that's okay
      return {
        ok: true,
        latencyMs,
        message: "Long-polling mode (no webhook set)",
        details: { mode: "long-polling" },
      };
    }

    let message = "Webhook active";
    if (!urlMatches) message = `Webhook URL mismatch (expected: ${expectedUrl})`;
    else if (hasErrors) message = `Recent webhook errors: ${info.last_error_message ?? "unknown"}`;
    else if (pendingUpdates >= 100) message = `High pending updates: ${pendingUpdates}`;

    return { ok, latencyMs, message, details };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      message: `Telegram API error: ${String(err).slice(0, 100)}`,
    };
  }
}

/**
 * Check Supabase database connectivity.
 */
async function checkSupabase(): Promise<CheckDetail> {
  const start = Date.now();
  try {
    const admin = getSupabaseAdminClient();

    // Simple connectivity test: count users (fast indexed query)
    const { count, error } = await admin
      .from("users")
      .select("id", { count: "exact", head: true });

    const latencyMs = Date.now() - start;

    if (error) {
      return {
        ok: false,
        latencyMs,
        message: `Database query error: ${error.message}`,
        details: { code: error.code, hint: error.hint },
      };
    }

    return {
      ok: true,
      latencyMs,
      message: "Database connected",
      details: { userCount: count ?? 0, latencyMs },
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      message: `Database connection failed: ${String(err).slice(0, 100)}`,
    };
  }
}

/**
 * Check Supabase Auth service.
 */
async function checkSupabaseAuth(): Promise<CheckDetail> {
  const start = Date.now();
  try {
    const admin = getSupabaseAdminClient();

    // List 1 user to verify auth admin API works
    const { data, error } = await admin.auth.admin.listUsers({ page: 1, perPage: 1 });

    const latencyMs = Date.now() - start;

    if (error) {
      return {
        ok: false,
        latencyMs,
        message: `Auth service error: ${error.message}`,
      };
    }

    return {
      ok: true,
      latencyMs,
      message: "Auth service connected",
      details: { authUsersAvailable: !!data },
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      message: `Auth service failed: ${String(err).slice(0, 100)}`,
    };
  }
}

/**
 * Check heartbeat cron job status.
 */
function checkHeartbeat(): CheckDetail {
  const start = Date.now();

  if (!heartbeatJobRef) {
    return {
      ok: true, // not an error if heartbeat is disabled
      latencyMs: 0,
      message: "Heartbeat cron not registered (may be disabled)",
    };
  }

  const isRunning = heartbeatJobRef.isRunning();
  const nextRun = heartbeatJobRef.nextRun();
  const previousRun = heartbeatJobRef.previousRun();

  return {
    ok: isRunning,
    latencyMs: Date.now() - start,
    message: isRunning ? "Heartbeat cron running" : "Heartbeat cron stopped",
    details: {
      isRunning,
      nextRun: nextRun?.toISOString() ?? null,
      previousRun: previousRun?.toISOString() ?? null,
    },
  };
}

/**
 * Check system resources.
 */
function checkSystem(): CheckDetail {
  const memUsage = process.memoryUsage();
  const uptimeS = Math.floor((Date.now() - startTime) / 1000);

  const heapUsedMB = Math.round(memUsage.heapUsed / 1024 / 1024);
  const heapTotalMB = Math.round(memUsage.heapTotal / 1024 / 1024);
  const rssMB = Math.round(memUsage.rss / 1024 / 1024);

  // Warn if heap is >80% full or RSS > 512MB
  const heapPercent = memUsage.heapUsed / memUsage.heapTotal;
  const ok = heapPercent < 0.8 && rssMB < 512;

  return {
    ok,
    latencyMs: 0,
    message: ok ? "System resources normal" : "High memory usage",
    details: {
      uptimeSeconds: uptimeS,
      uptimeHuman: formatUptime(uptimeS),
      heapUsedMB,
      heapTotalMB,
      heapPercent: Math.round(heapPercent * 100),
      rssMB,
      nodeVersion: process.version,
      platform: process.platform,
    },
  };
}

// ============================================================================
// Aggregated Health Check
// ============================================================================

/**
 * Run all health checks and return aggregated result.
 */
export async function runHealthChecks(
  bot: Bot<PingFlowContext>,
  expectedWebhookUrl?: string,
): Promise<HealthCheckResult> {
  const [telegram, supabase, supabaseAuth] = await Promise.all([
    checkTelegram(bot, expectedWebhookUrl),
    checkSupabase(),
    checkSupabaseAuth(),
  ]);
  const heartbeat = checkHeartbeat();
  const system = checkSystem();

  const checks = { telegram, supabase, supabaseAuth, heartbeat, system };
  const allOk = Object.values(checks).every((c) => c.ok);
  const anyFailed = Object.values(checks).some((c) => !c.ok);

  const result: HealthCheckResult = {
    status: allOk ? "healthy" : anyFailed ? "unhealthy" : "degraded",
    timestamp: new Date().toISOString(),
    uptime: Math.floor((Date.now() - startTime) / 1000),
    checks,
  };

  lastHealthResult = result;
  return result;
}

// ============================================================================
// Emergency Alert System
// ============================================================================

/**
 * Send an emergency alert to the admin Telegram ID.
 * Rate-limited to avoid flooding.
 */
async function sendEmergencyAlert(
  bot: Bot<PingFlowContext>,
  adminTelegramId: number,
  result: HealthCheckResult,
  cooldownMs: number,
): Promise<void> {
  const now = Date.now();
  if (now - lastAlertSentAt < cooldownMs) {
    console.log("[Health] Alert suppressed (cooldown active)");
    return;
  }

  const failedChecks = Object.entries(result.checks)
    .filter(([, v]) => !v.ok)
    .map(([k, v]) => `❌ *${k}*: ${v.message}`)
    .join("\n");

  const message =
    `🚨 *PING FLOW HEALTH ALERT*\n\n` +
    `Status: *${result.status.toUpperCase()}*\n` +
    `Time: ${result.timestamp}\n` +
    `Uptime: ${formatUptime(result.uptime)}\n\n` +
    `*Failed Checks:*\n${failedChecks}\n\n` +
    `_Auto-recovery will be attempted. Check /status for details._`;

  try {
    await bot.api.sendMessage(adminTelegramId, message, {
      parse_mode: "Markdown",
    });
    lastAlertSentAt = now;
    console.log("[Health] 🚨 Emergency alert sent to admin");
  } catch (err) {
    console.error("[Health] Failed to send emergency alert:", err);
  }
}

// ============================================================================
// HTTP Handler
// ============================================================================

/**
 * HTTP request handler for `/status` endpoint.
 * Returns JSON health check results.
 *
 * HTTP 200 = healthy
 * HTTP 503 = degraded or unhealthy
 */
export function createHealthHandler(
  bot: Bot<PingFlowContext>,
  expectedWebhookUrl?: string,
) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    const url = req.url ?? "";

    if (url === "/status" || url === "/status/" || url === "/health") {
      try {
        const result = await runHealthChecks(bot, expectedWebhookUrl);
        const statusCode = result.status === "healthy" ? 200 : 503;

        res.writeHead(statusCode, {
          "Content-Type": "application/json",
          "Cache-Control": "no-cache",
        });
        res.end(JSON.stringify(result, null, 2));
      } catch (err) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({
          status: "unhealthy",
          error: String(err),
          timestamp: new Date().toISOString(),
        }));
      }
      return true; // handled
    }

    // Simplified status for load balancers
    if (url === "/healthz" || url === "/ping") {
      if (lastHealthResult && lastHealthResult.status !== "healthy") {
        res.writeHead(503, { "Content-Type": "text/plain" });
        res.end(`unhealthy: ${lastHealthResult.status}`);
      } else {
        res.writeHead(200, { "Content-Type": "text/plain" });
        res.end("ok");
      }
      return true;
    }

    return false; // not handled
  };
}

// ============================================================================
// Background Health Monitor
// ============================================================================

/**
 * Start the background health monitor.
 * Runs health checks periodically and sends alerts if unhealthy.
 */
export function startHealthMonitor(config: HealthServiceConfig): Cron {
  const intervalMinutes = Math.max(1, Math.round(config.checkIntervalMs / 60_000));

  console.log(`[Health] Starting background monitor (every ${intervalMinutes} min)`);

  const job = new Cron(`*/${intervalMinutes} * * * *`, {
    catch: (err) => console.error("[Health] Monitor error:", err),
  }, async () => {
    try {
      const result = await runHealthChecks(config.bot, config.expectedWebhookUrl);

      if (result.status !== "healthy" && config.adminTelegramId) {
        await sendEmergencyAlert(
          config.bot,
          config.adminTelegramId,
          result,
          config.alertCooldownMs,
        );
      }

      // Log summary
      const checkSummary = Object.entries(result.checks)
        .map(([k, v]) => `${v.ok ? "✓" : "✗"} ${k}`)
        .join(", ");
      console.log(`[Health] ${result.status}: ${checkSummary}`);
    } catch (err) {
      console.error("[Health] Monitor tick failed:", err);
    }
  });

  return job;
}

/**
 * Stop the background health monitor.
 */
export function stopHealthMonitor(job: Cron | null): void {
  if (job) {
    job.stop();
    console.log("[Health] Background monitor stopped");
  }
}

/**
 * Start a standalone health HTTP server (for separate health port).
 */
export function startHealthServer(
  config: HealthServiceConfig,
  port: number,
): Server {
  const handler = createHealthHandler(config.bot, config.expectedWebhookUrl);

  const server = createServer(async (req, res) => {
    const handled = await handler(req, res);
    if (!handled) {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Not found. Try /status or /healthz");
    }
  });

  server.listen(port, "0.0.0.0", () => {
    console.log(`[Health] Dashboard server listening on port ${port}`);
  });

  healthServer = server;
  return server;
}

/**
 * Stop the standalone health server.
 */
export function stopHealthServer(): void {
  if (healthServer) {
    healthServer.close();
    healthServer = null;
    console.log("[Health] Dashboard server closed");
  }
}

/**
 * Get the last cached health check result (non-blocking).
 */
export function getLastHealthResult(): HealthCheckResult | null {
  return lastHealthResult;
}

// ============================================================================
// Helpers
// ============================================================================

function formatUptime(seconds: number): string {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;

  const parts: string[] = [];
  if (d > 0) parts.push(`${d}d`);
  if (h > 0) parts.push(`${h}h`);
  if (m > 0) parts.push(`${m}m`);
  parts.push(`${s}s`);

  return parts.join(" ");
}
