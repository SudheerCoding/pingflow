/**
 * Ping Flow — Logging Middleware
 *
 * Lightweight request logging for observability.
 * Logs update type, user, chat, and processing time.
 *
 * @module pingflow/middleware/logging
 */

import type { NextFunction } from "grammy";
import type { PingFlowContext } from "../types.js";

export async function loggingMiddleware(ctx: PingFlowContext, next: NextFunction): Promise<void> {
  const start = Date.now();
  const from = ctx.from;
  const chatId = ctx.chat?.id ?? "?";
  const updateType = ctx.updateType;

  try {
    await next();
  } finally {
    const ms = Date.now() - start;
    const user = from ? `@${from.username ?? from.id}` : "anon";
    console.log(`[PingFlow] ${updateType} from ${user} in chat ${chatId} — ${ms}ms`);
  }
}
