/**
 * Ping Flow — REST API Layer (Sprint 3)
 *
 * Hono-based API for the Bento Command Center UI.
 *
 * Routes:
 *   GET  /api/health              — Health check
 *   GET  /api/me                  — Current user profile + credits
 *   GET  /api/leads               — Lead pipeline
 *   GET  /api/leads/:id           — Single lead detail
 *   PATCH /api/leads/:id          — Update lead (status, notes)
 *   GET  /api/credits             — Credit summary
 *   GET  /api/credits/history     — Credit transaction history
 *   GET  /api/signals             — Recent signal activity log
 *   POST /api/signals/scan        — Trigger a lead scan
 *   POST /api/stripe/webhook      — Stripe webhook endpoint
 *
 * Auth: Bearer token (Supabase JWT) or API key
 *
 * @module pingflow/api
 */

import { Hono } from "hono";
import { cors } from "hono/cors";
import { getSupabaseAdminClient } from "../../supabase/client.js";
import {
  getCreditSummary,
  consumeCredits,
  hasCredits,
  verifyStripeSignature,
  processStripeWebhook,
  CREDIT_COSTS,
} from "../services/credits.js";
import type { CreditSummary } from "../services/credits.js";
import { generateDashboardHTML } from "../ui/dashboard.js";

// ============================================================================
// Types
// ============================================================================

type Variables = {
  userId: string;
  userTier: string;
};

// ============================================================================
// API Factory
// ============================================================================

export function createPingFlowAPI() {
  const api = new Hono<{ Variables: Variables }>();

  // ── CORS ──────────────────────────────────────────────────────────────
  api.use("*", cors({
    origin: ["http://localhost:5173", "http://localhost:3000", "https://app.pingflow.ai"],
    allowMethods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    allowHeaders: ["Content-Type", "Authorization"],
    credentials: true,
  }));

  // ── Auth Middleware ─────────────────────────────────────────────────
  api.use("/api/*", async (c, next) => {
    // Skip auth for webhook endpoints
    if (c.req.path.startsWith("/api/stripe/webhook")) return next();
    if (c.req.path === "/api/health") return next();

    const authHeader = c.req.header("Authorization");
    if (!authHeader?.startsWith("Bearer ")) {
      return c.json({ error: "Missing or invalid authorization" }, 401);
    }

    const token = authHeader.slice(7);

    // Verify JWT with Supabase
    const admin = getSupabaseAdminClient();
    const { data: { user }, error } = await admin.auth.getUser(token);

    if (error || !user) {
      return c.json({ error: "Invalid or expired token" }, 401);
    }

    // Get user tier
    const { data: userRow } = await admin
      .from("users")
      .select("subscription_tier")
      .eq("id", user.id)
      .maybeSingle();

    c.set("userId", user.id);
    c.set("userTier", userRow?.subscription_tier ?? "free");

    return next();
  });

  // ── Health ─────────────────────────────────────────────────────────
  api.get("/api/health", (c) => {
    return c.json({
      status: "ok",
      service: "pingflow-api",
      version: "3.0.0",
      timestamp: new Date().toISOString(),
    });
  });

  // ── Me (User Profile + Credits) ────────────────────────────────────
  api.get("/api/me", async (c) => {
    const userId = c.get("userId");
    const admin = getSupabaseAdminClient();

    const [{ data: user }, creditSummary] = await Promise.all([
      admin
        .from("users")
        .select("id, telegram_username, telegram_first_name, telegram_last_name, subscription_tier, company_name, job_title, industry, timezone, total_messages, total_tokens_used, total_cost_usd, last_active_at, created_at")
        .eq("id", userId)
        .single(),
      getCreditSummary(userId),
    ]);

    if (!user) {
      return c.json({ error: "User not found" }, 404);
    }

    return c.json({
      user: {
        id: user.id,
        username: user.telegram_username,
        firstName: user.telegram_first_name,
        lastName: user.telegram_last_name,
        tier: user.subscription_tier,
        company: user.company_name,
        jobTitle: user.job_title,
        industry: user.industry,
        timezone: user.timezone,
        stats: {
          totalMessages: user.total_messages,
          totalTokens: user.total_tokens_used,
          totalCostUsd: user.total_cost_usd,
        },
        lastActiveAt: user.last_active_at,
        memberSince: user.created_at,
      },
      credits: creditSummary,
    });
  });

  // ── Leads ──────────────────────────────────────────────────────────
  api.get("/api/leads", async (c) => {
    const userId = c.get("userId");
    const status = c.req.query("status");
    const limit = parseInt(c.req.query("limit") ?? "20", 10);
    const offset = parseInt(c.req.query("offset") ?? "0", 10);
    const admin = getSupabaseAdminClient();

    let query = admin
      .from("leads")
      .select("id, contact_name, contact_email, contact_company, contact_channel, status, source, score, priority, summary, notes, tags, next_followup_at, last_contacted_at, metadata, created_at, updated_at", { count: "exact" })
      .eq("user_id", userId)
      .order("score", { ascending: false })
      .range(offset, offset + limit - 1);

    if (status && status !== "all") {
      query = query.eq("status", status);
    } else {
      query = query.not("status", "in", '("won","lost","archived")');
    }

    const { data: leads, count, error } = await query;

    if (error) {
      return c.json({ error: error.message }, 500);
    }

    return c.json({
      leads: (leads ?? []).map(l => ({
        id: l.id,
        contactName: l.contact_name,
        contactEmail: l.contact_email,
        contactCompany: l.contact_company,
        contactChannel: l.contact_channel,
        status: l.status,
        source: l.source,
        score: l.score,
        priority: l.priority,
        summary: l.summary,
        notes: l.notes,
        tags: l.tags,
        nextFollowupAt: l.next_followup_at,
        lastContactedAt: l.last_contacted_at,
        source: ((l.metadata as Record<string, unknown>)?.source as string) ?? "unknown",
        createdAt: l.created_at,
        updatedAt: l.updated_at,
      })),
      total: count ?? 0,
      limit,
      offset,
    });
  });

  api.get("/api/leads/:id", async (c) => {
    const userId = c.get("userId");
    const leadId = c.req.param("id");
    const admin = getSupabaseAdminClient();

    const { data: lead, error } = await admin
      .from("leads")
      .select("*")
      .eq("id", leadId)
      .eq("user_id", userId)
      .maybeSingle();

    if (error || !lead) {
      return c.json({ error: "Lead not found" }, 404);
    }

    return c.json({ lead });
  });

  api.patch("/api/leads/:id", async (c) => {
    const userId = c.get("userId");
    const leadId = c.req.param("id");
    const body = await c.req.json<{ status?: string; notes?: string; tags?: string[] }>();
    const admin = getSupabaseAdminClient();

    const updates: Record<string, unknown> = {};
    if (body.status) updates.status = body.status;
    if (body.notes !== undefined) updates.notes = body.notes;
    if (body.tags) updates.tags = body.tags;

    const { error } = await admin
      .from("leads")
      .update(updates)
      .eq("id", leadId)
      .eq("user_id", userId);

    if (error) {
      return c.json({ error: error.message }, 500);
    }

    return c.json({ success: true });
  });

  // ── Credits ────────────────────────────────────────────────────────
  api.get("/api/credits", async (c) => {
    const userId = c.get("userId");
    const summary = await getCreditSummary(userId);
    return c.json({ credits: summary });
  });

  api.get("/api/credits/history", async (c) => {
    const userId = c.get("userId");
    const limit = parseInt(c.req.query("limit") ?? "20", 10);
    const admin = getSupabaseAdminClient();

    const { data: transactions, error } = await admin
      .from("credit_transactions")
      .select("id, action, amount, balance_before, balance_after, description, reference_type, created_at")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(limit);

    if (error) {
      return c.json({ error: error.message }, 500);
    }

    return c.json({ transactions: transactions ?? [] });
  });

  // ── Signals Activity ───────────────────────────────────────────────
  api.get("/api/signals", async (c) => {
    const userId = c.get("userId");
    const limit = parseInt(c.req.query("limit") ?? "20", 10);
    const admin = getSupabaseAdminClient();

    // Get recent leads as "signal activity"
    const { data: signals, error } = await admin
      .from("leads")
      .select("id, contact_name, contact_company, source, score, priority, summary, status, created_at")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(limit);

    if (error) {
      return c.json({ error: error.message }, 500);
    }

    return c.json({
      signals: (signals ?? []).map(s => ({
        id: s.id,
        contactName: s.contact_name,
        company: s.contact_company,
        source: s.source,
        score: s.score,
        priority: s.priority,
        summary: s.summary,
        status: s.status,
        detectedAt: s.created_at,
      })),
    });
  });

  api.post("/api/signals/scan", async (c) => {
    const userId = c.get("userId");

    // Check credits
    const canScan = await hasCredits(userId, CREDIT_COSTS.leadScan);
    if (!canScan) {
      return c.json({
        error: "insufficient_credits",
        message: "Not enough credits for a lead scan. Upgrade to Pro for more.",
      }, 402);
    }

    // Consume credits
    const result = await consumeCredits(
      userId,
      CREDIT_COSTS.leadScan,
      "Manual lead scan from dashboard",
      "lead_scan",
    );

    if (!result.success) {
      return c.json({ error: result.error }, 500);
    }

    return c.json({
      success: true,
      message: "Lead scan initiated. Results will appear in your pipeline.",
      creditsConsumed: CREDIT_COSTS.leadScan,
      creditsRemaining: result.balanceAfter,
    });
  });

  // ── Stripe Webhook ─────────────────────────────────────────────────
  api.post("/api/stripe/webhook", async (c) => {
    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
    if (!webhookSecret) {
      return c.json({ error: "Stripe webhook not configured" }, 500);
    }

    const signature = c.req.header("stripe-signature") ?? "";
    const rawBody = await c.req.text();

    const event = verifyStripeSignature(rawBody, signature, webhookSecret);
    if (!event) {
      return c.json({ error: "Invalid signature" }, 400);
    }

    const result = await processStripeWebhook(event);
    return c.json(result, result.processed ? 200 : 500);
  });

  // ── Dashboard UI ───────────────────────────────────────────────────
  api.get("/dashboard", (c) => {
    const html = generateDashboardHTML("/api");
    return c.html(html);
  });

  return api;
}
