/**
 * Ping Flow — Rate Limit Middleware
 *
 * Checks per-user daily message limits against the usage_tracking table.
 * Uses the cached settings from the settings-store to avoid extra DB hits.
 *
 * @module pingflow/middleware/rate-limit
 */

import type { NextFunction } from "grammy";
import type { PingFlowContext } from "../types.js";
import { getSupabaseAdminClient } from "../../supabase/client.js";

/** In-memory rate limit cache to avoid hitting DB on every message */
const rateLimitCache = new Map<string, { count: number; resetAt: number }>();
const CACHE_TTL_MS = 60_000; // 1 minute

export async function rateLimitMiddleware(ctx: PingFlowContext, next: NextFunction): Promise<void> {
  const userId = ctx.session.userId;
  if (!userId) return next();

  // Only rate-limit actual messages, not commands or callbacks
  if (!ctx.message?.text && !ctx.message?.photo && !ctx.message?.voice) {
    return next();
  }

  const now = Date.now();
  const cached = rateLimitCache.get(userId);

  if (cached && cached.resetAt > now) {
    // Check against the default limit (100/day for free tier)
    if (cached.count >= 100) {
      await ctx.reply(
        "You've reached your daily message limit. Upgrade to Pro for unlimited messages, or try again tomorrow.",
      );
      return;
    }
    cached.count++;
    return next();
  }

  // Cache miss or expired — check DB
  const admin = getSupabaseAdminClient();
  const today = new Date().toISOString().slice(0, 10);

  const { data: usage } = await admin
    .from("usage_tracking")
    .select("message_count")
    .eq("user_id", userId)
    .eq("date", today)
    .maybeSingle();

  const { data: settings } = await admin
    .from("user_settings")
    .select("daily_message_limit")
    .eq("user_id", userId)
    .maybeSingle();

  const limit = settings?.daily_message_limit ?? 100;
  const currentCount = usage?.message_count ?? 0;

  if (currentCount >= limit) {
    await ctx.reply(
      "You've reached your daily message limit. Upgrade to Pro for unlimited messages, or try again tomorrow.",
    );
    return;
  }

  // Cache the result until next minute
  rateLimitCache.set(userId, {
    count: currentCount + 1,
    resetAt: now + CACHE_TTL_MS,
  });

  return next();
}

/** Clear rate limit cache (for testing) */
export function clearRateLimitCache(): void {
  rateLimitCache.clear();
}
