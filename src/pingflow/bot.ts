/**
 * Ping Flow — grammY Bot Factory
 *
 * Creates and configures the Telegram bot instance with:
 * - Session middleware (backed by Supabase)
 * - Rate limiting (grammY transformer-throttler)
 * - Sequential message processing per chat
 * - Error boundary with graceful degradation
 *
 * @module pingflow/bot
 */

import { Bot, session, GrammyError, HttpError } from "grammy";
import { sequentialize } from "@grammyjs/runner";
import { apiThrottler } from "@grammyjs/transformer-throttler";
import type { PingFlowContext, PingFlowSessionData, PingFlowBotConfig } from "./types.js";
import { EMPTY_SESSION } from "./types.js";
import { registerCoreHandlers } from "./handlers.js";
import { registerCommands } from "./commands.js";
import { userMiddleware } from "./middleware/user.js";
import { rateLimitMiddleware } from "./middleware/rate-limit.js";
import { loggingMiddleware } from "./middleware/logging.js";

/**
 * Create a fully configured Ping Flow Telegram bot.
 *
 * Call `.start()` for long-polling or use `createWebhookCallback()` for webhooks.
 */
export function createPingFlowBot(config: PingFlowBotConfig) {
  const bot = new Bot<PingFlowContext>(config.token);

  // ---------------------------------------------------------------------------
  // 1. Transformer: API throttling (Telegram rate limits: 30 msg/sec, 20 msg/min per chat)
  // ---------------------------------------------------------------------------
  const throttler = apiThrottler();
  bot.api.config.use(throttler);

  // ---------------------------------------------------------------------------
  // 2. Sequentialise updates per chat to avoid race conditions
  // ---------------------------------------------------------------------------
  bot.use(
    sequentialize((ctx) => {
      const chatId = ctx.chat?.id;
      return chatId ? [String(chatId)] : [];
    }),
  );

  // ---------------------------------------------------------------------------
  // 3. Session middleware (in-memory; state is replicated to Supabase on write)
  // ---------------------------------------------------------------------------
  bot.use(
    session<PingFlowSessionData, PingFlowContext>({
      initial: () => ({ ...EMPTY_SESSION }),
    }),
  );

  // ---------------------------------------------------------------------------
  // 4. Middleware stack
  // ---------------------------------------------------------------------------
  bot.use(loggingMiddleware);
  bot.use(userMiddleware);
  bot.use(rateLimitMiddleware);

  // ---------------------------------------------------------------------------
  // 5. Command + message handlers
  // ---------------------------------------------------------------------------
  registerCommands(bot);
  registerCoreHandlers(bot);

  // ---------------------------------------------------------------------------
  // 6. Global error handler
  // ---------------------------------------------------------------------------
  bot.catch((err) => {
    const ctx = err.ctx;
    const e = err.error;
    const chatId = ctx.chat?.id ?? "unknown";

    if (e instanceof GrammyError) {
      console.error(`[PingFlow] Grammy error in chat ${chatId}:`, e.description);
    } else if (e instanceof HttpError) {
      console.error(`[PingFlow] HTTP error in chat ${chatId}:`, e);
    } else {
      console.error(`[PingFlow] Unexpected error in chat ${chatId}:`, e);
    }

    // Best-effort: tell the user something went wrong
    ctx.reply("Sorry, something went wrong. Please try again.").catch(() => {});
  });

  return bot;
}
