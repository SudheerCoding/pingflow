/**
 * Ping Flow — User Middleware
 *
 * Runs on every update. Ensures the Telegram sender has a Supabase
 * user + profile + users row.  Sets `ctx.session.userId` for downstream.
 *
 * First-time users are auto-registered (Telegram → Supabase auth → profile →
 * users row → channel_connection).  Returning users are resolved in a single
 * indexed query.
 *
 * @module pingflow/middleware/user
 */

import type { NextFunction } from "grammy";
import type { PingFlowContext } from "../types.js";
import { getSupabaseAdminClient } from "../../supabase/client.js";
import type { PingFlowUser } from "../../supabase/types.js";

/**
 * Resolve or create the Supabase user for this Telegram sender.
 */
export async function userMiddleware(ctx: PingFlowContext, next: NextFunction): Promise<void> {
  // Skip updates without a sender (channel posts, etc.)
  const from = ctx.from;
  if (!from) return next();

  const telegramUserId = from.id;

  // Fast path: session already resolved
  if (ctx.session.userId) {
    return next();
  }

  const admin = getSupabaseAdminClient();

  // ── Try to find existing user by telegram_user_id ──────────────────────
  const { data: existingUser } = await admin
    .from("users")
    .select("id")
    .eq("telegram_user_id", telegramUserId)
    .maybeSingle();

  if (existingUser) {
    ctx.session.userId = existingUser.id;
    // Derive session key
    const chatId = ctx.chat?.id ?? telegramUserId;
    ctx.session.sessionKey = `telegram:${telegramUserId}:${chatId}`;
    return next();
  }

  // ── First-time user: register via Supabase auth ────────────────────────
  const email = `tg_${telegramUserId}@pingflow.auto`;
  const password = `pf_${telegramUserId}_${Date.now()}_${Math.random().toString(36).slice(2)}`;

  const { data: authData, error: authError } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: {
      display_name: [from.first_name, from.last_name].filter(Boolean).join(" "),
      telegram_user_id: telegramUserId,
    },
  });

  if (authError || !authData.user) {
    console.error("[PingFlow] Failed to create auth user:", authError?.message);
    return next();
  }

  const userId = authData.user.id;

  // The handle_new_user trigger auto-creates profiles + user_settings.
  // The handle_new_pingflow_user trigger auto-creates the users row.
  // We just need to update the users row with Telegram-specific data
  // and create the channel_connection.

  // Small delay to let triggers complete
  await new Promise((r) => setTimeout(r, 200));

  // Update users row with Telegram metadata
  await admin
    .from("users")
    .update({
      telegram_user_id: telegramUserId,
      telegram_username: from.username ?? null,
      telegram_first_name: from.first_name ?? null,
      telegram_last_name: from.last_name ?? null,
      telegram_language: from.language_code ?? "en",
      onboarding_step: "welcome",
    } satisfies Partial<PingFlowUser>)
    .eq("id", userId);

  // Create channel connection
  await admin.from("channel_connections").upsert(
    {
      user_id: userId,
      channel: "telegram",
      channel_user_id: String(telegramUserId),
      channel_username: from.username ?? null,
      display_name: [from.first_name, from.last_name].filter(Boolean).join(" ") || null,
      is_verified: true,
      is_active: true,
    },
    { onConflict: "channel,channel_user_id" },
  );

  // Generate referral code
  const { data: refCode } = await admin.rpc("generate_referral_code");
  if (refCode) {
    await admin.from("users").update({ referral_code: refCode as string }).eq("id", userId);
  }

  ctx.session.userId = userId;
  const chatId = ctx.chat?.id ?? telegramUserId;
  ctx.session.sessionKey = `telegram:${telegramUserId}:${chatId}`;
  ctx.session.onboardingStep = "welcome";

  return next();
}
