/**
 * Ping Flow — Credit System Service
 *
 * Credit-based monetization engine:
 *
 *   Free Tier:  30 credits/month, no proactive Heartbeat
 *   Pro Tier:   600 credits/month ($49/mo), proactive 9 AM Heartbeat, deep analysis
 *   Team:       2000 credits/month ($149/mo)
 *   Enterprise: 10000 credits/month (custom)
 *
 * Credit costs:
 *   Lead scan (per batch):     1 credit
 *   Deep analysis (L2 Opus):   2 credits
 *   Outreach draft:            1 credit
 *   Heartbeat daily briefing:  1 credit (PRO only)
 *
 * Stripe Integration:
 *   checkout.session.completed  → reset_credits(user, 'pro')
 *   customer.subscription.updated → update tier
 *   customer.subscription.deleted → downgrade to free
 *   invoice.payment_succeeded   → reset_credits for renewal
 *
 * @module pingflow/services/credits
 */

import { getSupabaseAdminClient } from "../../supabase/client.js";
import type { Json } from "../../supabase/types.js";
import { createHmac } from "node:crypto";

// ============================================================================
// Types
// ============================================================================

export interface CreditSummary {
  balance: number;
  monthlyQuota: number;
  tier: "free" | "pro" | "team" | "enterprise";
  usagePercent: number;
  cycleStart: string;
  cycleEnd: string;
  daysRemaining: number;
}

export interface ConsumeResult {
  success: boolean;
  error?: string;
  balanceBefore?: number;
  balanceAfter?: number;
  consumed?: number;
  tier?: string;
}

export interface TierConfig {
  name: string;
  monthlyCredits: number;
  priceUsd: number;
  features: {
    proactiveHeartbeat: boolean;
    deepAnalysis: boolean;
    customKeywords: boolean;
    prioritySupport: boolean;
    maxSources: number;
  };
}

// ============================================================================
// Tier Configuration
// ============================================================================

export const TIER_CONFIG: Record<string, TierConfig> = {
  free: {
    name: "Free",
    monthlyCredits: 30,
    priceUsd: 0,
    features: {
      proactiveHeartbeat: false,
      deepAnalysis: false,
      customKeywords: false,
      prioritySupport: false,
      maxSources: 2,
    },
  },
  pro: {
    name: "Pro",
    monthlyCredits: 600,
    priceUsd: 49,
    features: {
      proactiveHeartbeat: true,
      deepAnalysis: true,
      customKeywords: true,
      prioritySupport: false,
      maxSources: 5,
    },
  },
  team: {
    name: "Team",
    monthlyCredits: 2000,
    priceUsd: 149,
    features: {
      proactiveHeartbeat: true,
      deepAnalysis: true,
      customKeywords: true,
      prioritySupport: true,
      maxSources: 10,
    },
  },
  enterprise: {
    name: "Enterprise",
    monthlyCredits: 10000,
    priceUsd: -1, // custom pricing
    features: {
      proactiveHeartbeat: true,
      deepAnalysis: true,
      customKeywords: true,
      prioritySupport: true,
      maxSources: 99,
    },
  },
};

/** Credit costs per operation */
export const CREDIT_COSTS = {
  leadScan: 1,
  deepAnalysis: 2,
  outreachDraft: 1,
  heartbeat: 1,
  aiMessage: 1,
} as const;

// ============================================================================
// Credit Operations
// ============================================================================

/**
 * Check if a user has enough credits for an operation.
 */
export async function hasCredits(
  userId: string,
  amount: number = 1,
): Promise<boolean> {
  const admin = getSupabaseAdminClient();
  const { data, error } = await admin.rpc("has_credits", {
    p_user_id: userId,
    p_amount: amount,
  });

  if (error) {
    console.error("[Credits] has_credits error:", error.message);
    // Fail open — don't block users on DB errors
    return true;
  }

  return data as boolean;
}

/**
 * Consume credits for an operation (atomic with audit trail).
 */
export async function consumeCredits(
  userId: string,
  amount: number,
  description: string,
  refType?: string,
  refId?: string,
): Promise<ConsumeResult> {
  const admin = getSupabaseAdminClient();
  const { data, error } = await admin.rpc("consume_credits", {
    p_user_id: userId,
    p_amount: amount,
    p_description: description,
    p_ref_type: refType ?? null,
    p_ref_id: refId ?? null,
  });

  if (error) {
    console.error("[Credits] consume_credits error:", error.message);
    return { success: false, error: error.message };
  }

  const result = data as Record<string, unknown>;
  return {
    success: result.success as boolean,
    error: result.error as string | undefined,
    balanceBefore: result.balance_before as number | undefined,
    balanceAfter: result.balance_after as number | undefined,
    consumed: result.consumed as number | undefined,
    tier: result.tier as string | undefined,
  };
}

/**
 * Get the credit summary for a user.
 */
export async function getCreditSummary(userId: string): Promise<CreditSummary> {
  const admin = getSupabaseAdminClient();
  const { data, error } = await admin.rpc("get_credit_summary", {
    p_user_id: userId,
  });

  if (error || !data) {
    console.error("[Credits] get_credit_summary error:", error?.message);
    return {
      balance: 30,
      monthlyQuota: 30,
      tier: "free",
      usagePercent: 0,
      cycleStart: new Date().toISOString(),
      cycleEnd: new Date(Date.now() + 30 * 86400_000).toISOString(),
      daysRemaining: 30,
    };
  }

  const summary = data as Record<string, unknown>;
  return {
    balance: (summary.balance as number) ?? 30,
    monthlyQuota: (summary.monthly_quota as number) ?? 30,
    tier: (summary.tier as CreditSummary["tier"]) ?? "free",
    usagePercent: (summary.usage_percent as number) ?? 0,
    cycleStart: (summary.cycle_start as string) ?? new Date().toISOString(),
    cycleEnd: (summary.cycle_end as string) ?? new Date(Date.now() + 30 * 86400_000).toISOString(),
    daysRemaining: (summary.days_remaining as number) ?? 30,
  };
}

/**
 * Reset credits for a user (used by Stripe webhook or monthly cron).
 */
export async function resetCredits(
  userId: string,
  newTier?: string,
  stripeCustomerId?: string,
  stripeSubscriptionId?: string,
): Promise<{ success: boolean; tier: string; balance: number }> {
  const admin = getSupabaseAdminClient();
  const { data, error } = await admin.rpc("reset_credits", {
    p_user_id: userId,
    p_new_tier: newTier ?? null,
    p_stripe_customer_id: stripeCustomerId ?? null,
    p_stripe_subscription_id: stripeSubscriptionId ?? null,
  });

  if (error) {
    console.error("[Credits] reset_credits error:", error.message);
    return { success: false, tier: "free", balance: 0 };
  }

  const result = data as Record<string, unknown>;
  return {
    success: (result.success as boolean) ?? false,
    tier: (result.tier as string) ?? "free",
    balance: (result.balance as number) ?? 0,
  };
}

/**
 * Get user's tier features.
 */
export function getTierFeatures(tier: string): TierConfig {
  return TIER_CONFIG[tier] ?? TIER_CONFIG.free;
}

/**
 * Check if user has a specific feature enabled for their tier.
 */
export async function hasFeature(
  userId: string,
  feature: keyof TierConfig["features"],
): Promise<boolean> {
  const summary = await getCreditSummary(userId);
  const tierConfig = getTierFeatures(summary.tier);
  return tierConfig.features[feature] as boolean;
}

// ============================================================================
// Stripe Webhook Bridge
// ============================================================================

/**
 * Verify Stripe webhook signature.
 * Returns the parsed event payload if valid, null if invalid.
 */
export function verifyStripeSignature(
  rawBody: string,
  signature: string,
  webhookSecret: string,
): Record<string, unknown> | null {
  if (!signature || !webhookSecret) return null;

  try {
    const parts = signature.split(",").reduce<Record<string, string>>((acc, part) => {
      const [key, value] = part.split("=");
      if (key && value) acc[key.trim()] = value.trim();
      return acc;
    }, {});

    const timestamp = parts.t;
    const v1Signature = parts.v1;
    if (!timestamp || !v1Signature) return null;

    // Check timestamp tolerance (5 minutes)
    const now = Math.floor(Date.now() / 1000);
    if (Math.abs(now - parseInt(timestamp, 10)) > 300) {
      console.error("[Stripe] Webhook timestamp too old");
      return null;
    }

    // Compute expected signature
    const payload = `${timestamp}.${rawBody}`;
    const expected = createHmac("sha256", webhookSecret)
      .update(payload, "utf8")
      .digest("hex");

    // Constant-time comparison
    if (expected.length !== v1Signature.length) return null;
    let mismatch = 0;
    for (let i = 0; i < expected.length; i++) {
      mismatch |= expected.charCodeAt(i) ^ v1Signature.charCodeAt(i);
    }
    if (mismatch !== 0) {
      console.error("[Stripe] Webhook signature mismatch");
      return null;
    }

    return JSON.parse(rawBody) as Record<string, unknown>;
  } catch (err) {
    console.error("[Stripe] Signature verification error:", err);
    return null;
  }
}

/**
 * Process a Stripe webhook event.
 *
 * Handles:
 *   checkout.session.completed   → upgrade user to PRO, reset credits
 *   customer.subscription.updated → update tier if changed
 *   customer.subscription.deleted → downgrade to free
 *   invoice.payment_succeeded    → reset credits for renewal
 */
export async function processStripeWebhook(
  event: Record<string, unknown>,
): Promise<{ processed: boolean; action?: string; error?: string }> {
  const admin = getSupabaseAdminClient();
  const eventId = event.id as string;
  const eventType = event.type as string;

  // Idempotency check — don't process the same event twice
  const { data: existing } = await admin
    .from("stripe_events")
    .select("id, processed")
    .eq("id", eventId)
    .maybeSingle();

  if (existing?.processed) {
    console.log(`[Stripe] Event ${eventId} already processed — skipping`);
    return { processed: true, action: "already_processed" };
  }

  // Store the event
  await admin.from("stripe_events").upsert({
    id: eventId,
    event_type: eventType,
    payload: event as unknown as Json,
    processed: false,
  }, { onConflict: "id" });

  try {
    let action = "unknown";

    switch (eventType) {
      case "checkout.session.completed": {
        action = await handleCheckoutCompleted(event);
        break;
      }
      case "customer.subscription.updated": {
        action = await handleSubscriptionUpdated(event);
        break;
      }
      case "customer.subscription.deleted": {
        action = await handleSubscriptionDeleted(event);
        break;
      }
      case "invoice.payment_succeeded": {
        action = await handleInvoicePaymentSucceeded(event);
        break;
      }
      default: {
        console.log(`[Stripe] Unhandled event type: ${eventType}`);
        action = "unhandled";
      }
    }

    // Mark as processed
    await admin
      .from("stripe_events")
      .update({ processed: true, processed_at: new Date().toISOString() })
      .eq("id", eventId);

    return { processed: true, action };
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    console.error(`[Stripe] Error processing ${eventType}:`, errorMsg);

    await admin
      .from("stripe_events")
      .update({ error: errorMsg })
      .eq("id", eventId);

    return { processed: false, error: errorMsg };
  }
}

// ============================================================================
// Stripe Event Handlers
// ============================================================================

/**
 * Handle checkout.session.completed — new subscription purchased.
 * Maps Stripe customer email to Supabase user and resets credits.
 */
async function handleCheckoutCompleted(event: Record<string, unknown>): Promise<string> {
  const obj = (event.data as Record<string, unknown>)?.object as Record<string, unknown>;
  const customerEmail = obj?.customer_email as string | undefined;
  const customerId = obj?.customer as string | undefined;
  const subscriptionId = obj?.subscription as string | undefined;
  const metadata = obj?.metadata as Record<string, string> | undefined;

  // Try to find the user by Stripe metadata or email
  const userId = metadata?.user_id ?? await findUserByEmail(customerEmail);
  if (!userId) {
    console.error("[Stripe] checkout.session.completed: Cannot find user for", customerEmail);
    return "user_not_found";
  }

  // Determine tier from the price/product (simplified — in production, check line items)
  const tier = metadata?.tier ?? "pro";

  const result = await resetCredits(userId, tier, customerId, subscriptionId);
  console.log(`[Stripe] Checkout completed: user=${userId.slice(0, 8)} tier=${tier} balance=${result.balance}`);

  return `checkout_${tier}`;
}

/**
 * Handle subscription.updated — plan change (upgrade/downgrade).
 */
async function handleSubscriptionUpdated(event: Record<string, unknown>): Promise<string> {
  const obj = (event.data as Record<string, unknown>)?.object as Record<string, unknown>;
  const customerId = obj?.customer as string | undefined;
  const subscriptionId = obj?.id as string | undefined;
  const status = obj?.status as string | undefined;
  const metadata = obj?.metadata as Record<string, string> | undefined;

  if (status === "canceled" || status === "past_due") {
    // Handle downgrade in the deleted handler
    return `subscription_${status}`;
  }

  const userId = metadata?.user_id ?? await findUserByStripeCustomer(customerId);
  if (!userId) return "user_not_found";

  const tier = metadata?.tier ?? "pro";
  await resetCredits(userId, tier, customerId, subscriptionId);
  console.log(`[Stripe] Subscription updated: user=${userId.slice(0, 8)} tier=${tier}`);

  return `subscription_updated_${tier}`;
}

/**
 * Handle subscription.deleted — subscription cancelled, downgrade to free.
 */
async function handleSubscriptionDeleted(event: Record<string, unknown>): Promise<string> {
  const obj = (event.data as Record<string, unknown>)?.object as Record<string, unknown>;
  const customerId = obj?.customer as string | undefined;
  const metadata = obj?.metadata as Record<string, string> | undefined;

  const userId = metadata?.user_id ?? await findUserByStripeCustomer(customerId);
  if (!userId) return "user_not_found";

  await resetCredits(userId, "free");
  console.log(`[Stripe] Subscription deleted: user=${userId.slice(0, 8)} downgraded to free`);

  return "downgraded_to_free";
}

/**
 * Handle invoice.payment_succeeded — monthly renewal, reset credits.
 */
async function handleInvoicePaymentSucceeded(event: Record<string, unknown>): Promise<string> {
  const obj = (event.data as Record<string, unknown>)?.object as Record<string, unknown>;
  const customerId = obj?.customer as string | undefined;
  const subscriptionId = obj?.subscription as string | undefined;
  const metadata = obj?.metadata as Record<string, string> | undefined;

  const userId = metadata?.user_id ?? await findUserByStripeCustomer(customerId);
  if (!userId) return "user_not_found";

  // Get current tier
  const summary = await getCreditSummary(userId);
  await resetCredits(userId, summary.tier, customerId, subscriptionId as string | undefined);
  console.log(`[Stripe] Invoice paid: user=${userId.slice(0, 8)} tier=${summary.tier} credits reset`);

  return `invoice_paid_${summary.tier}`;
}

// ============================================================================
// User Lookup Helpers
// ============================================================================

async function findUserByEmail(email?: string): Promise<string | null> {
  if (!email) return null;
  const admin = getSupabaseAdminClient();

  // Look up by profile email
  const { data } = await admin
    .from("profiles")
    .select("id")
    .eq("email", email)
    .maybeSingle();

  return data?.id ?? null;
}

async function findUserByStripeCustomer(customerId?: string): Promise<string | null> {
  if (!customerId) return null;
  const admin = getSupabaseAdminClient();

  const { data } = await admin
    .from("credits")
    .select("user_id")
    .eq("stripe_customer_id", customerId)
    .maybeSingle();

  return data?.user_id ?? null;
}

// ============================================================================
// Credit Usage Display (for Telegram)
// ============================================================================

/**
 * Build a credit status message for Telegram display.
 */
export function buildCreditStatusMessage(summary: CreditSummary): string {
  const used = summary.monthlyQuota - summary.balance;
  const pct = summary.usagePercent;

  // Visual gauge: ████░░░░░░ 40%
  const filled = Math.round(pct / 10);
  const empty = 10 - filled;
  const gauge = "█".repeat(filled) + "░".repeat(empty);

  const tierEmoji: Record<string, string> = {
    free: "🆓",
    pro: "⭐",
    team: "🏢",
    enterprise: "🏰",
  };

  const emoji = tierEmoji[summary.tier] ?? "📊";

  return [
    `${emoji} *Credit Balance — ${summary.tier.toUpperCase()}*`,
    ``,
    `\`${gauge}\` ${pct}% used`,
    `💳 ${summary.balance}/${summary.monthlyQuota} credits remaining`,
    `📊 ${used} credits used this cycle`,
    `📅 Resets in ${summary.daysRemaining} days`,
    ``,
    summary.tier === "free"
      ? `💡 _Upgrade to Pro for 600 credits/month and proactive heartbeat_`
      : `✅ _Pro features active: Deep analysis, proactive heartbeat_`,
  ].join("\n");
}
