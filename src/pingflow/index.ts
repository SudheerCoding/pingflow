/**
 * Ping Flow — Module Index
 *
 * Barrel export for programmatic usage.
 * For the standalone bot, run `src/pingflow/main.ts` directly.
 *
 * @module pingflow
 */

// Bot factory
export { createPingFlowBot } from "./bot.js";

// Types
export type {
  PingFlowContext,
  PingFlowSessionData,
  PingFlowBotConfig,
  AgentRequest,
  AgentResponse,
  AgentAttachment,
} from "./types.js";
export { EMPTY_SESSION } from "./types.js";

// Commands & handlers (for extension)
export { registerCommands } from "./commands.js";
export { registerCoreHandlers } from "./handlers.js";

// Middleware (for custom bot configurations)
export { userMiddleware } from "./middleware/user.js";
export { rateLimitMiddleware, clearRateLimitCache } from "./middleware/rate-limit.js";
export { loggingMiddleware } from "./middleware/logging.js";

// ── Sprint 2: Skills ──────────────────────────────────────────────────
export {
  scanSignals,
  scoreSignal,
  createLeadFromSignal,
  notifyUserOfLead,
  runLeadGenPipeline,
} from "./skills/lead-gen.js";
export type { Signal, ScoredSignal } from "./skills/lead-gen.js";

export {
  parseApprovalAction,
  findPendingLead,
  processApprovalAction,
} from "./skills/approval-loop.js";
export type { ApprovalAction, PendingLead } from "./skills/approval-loop.js";

// ── Sprint 3: Scout-Sniper Engine ────────────────────────────────────
export {
  runScoutSniperPipeline,
} from "./skills/lead-gen-skill.js";
export type {
  ScoutSourceConfig,
  ScoutConfig,
  ScoutDiscovery,
  L1Extraction,
  L2Analysis,
} from "./skills/lead-gen-skill.js";

// ── Sprint 2: Services ────────────────────────────────────────────────
export {
  startHeartbeat,
  stopHeartbeat,
  triggerHeartbeatNow,
  sendHeartbeatToSingleUser,
} from "./services/heartbeat.js";
export type { HeartbeatConfig } from "./services/heartbeat.js";

export {
  runHealthChecks,
  createHealthHandler,
  startHealthMonitor,
  stopHealthMonitor,
  startHealthServer,
  stopHealthServer,
  setHeartbeatRef,
  getLastHealthResult,
} from "./services/health.js";
export type {
  HealthCheckResult,
  CheckDetail,
  HealthServiceConfig,
} from "./services/health.js";

// ── Sprint 3: Credit System ──────────────────────────────────────────
export {
  hasCredits,
  consumeCredits,
  getCreditSummary,
  resetCredits,
  getTierFeatures,
  hasFeature,
  verifyStripeSignature,
  processStripeWebhook,
  buildCreditStatusMessage,
  TIER_CONFIG,
  CREDIT_COSTS,
} from "./services/credits.js";
export type {
  CreditSummary,
  ConsumeResult,
  TierConfig,
} from "./services/credits.js";
