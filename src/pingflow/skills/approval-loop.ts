/**
 * Ping Flow — Draft Approval Loop
 *
 * State machine for lead outreach approval:
 *
 *   ┌──────────────────────────────────────────────────────────┐
 *   │  Bot sends lead notification (pending_approval = true)   │
 *   └──────────────┬───────────────────────────────────────────┘
 *                  │
 *        ┌────────▼─────────┐
 *        │  User replies...  │
 *        └────────┬─────────┘
 *                 │
 *    ┌────────────┼────────────┬─────────────────┐
 *    ▼            ▼            ▼                 ▼
 *  "GO"      "SKIP"     "EDIT <msg>"      (ignore)
 *    │            │            │
 *    ▼            ▼            ▼
 *  Execute    Archive     Update draft
 *  outreach   the lead    + re-prompt
 *    │            │
 *    ▼            ▼
 *  Status →    Status →
 *  "contacted"  "archived"
 *
 * How it works:
 *   - The lead-gen skill stores `metadata.pending_approval = true` on the lead
 *   - This module intercepts text messages that match GO/SKIP/EDIT
 *   - It finds the most recent pending lead for the user
 *   - Processes the action and updates the lead status in Supabase
 *
 * @module pingflow/skills/approval-loop
 */

import { getSupabaseAdminClient } from "../../supabase/client.js";
import type { Bot } from "grammy";
import type { PingFlowContext } from "../types.js";

// ============================================================================
// Types
// ============================================================================

export type ApprovalAction =
  | { kind: "go" }
  | { kind: "skip" }
  | { kind: "edit"; customMessage: string }
  | { kind: "none" };

export interface PendingLead {
  id: string;
  contactName: string;
  contactCompany: string | null;
  contactChannel: string | null;
  contactChannelUid: string | null;
  score: number | null;
  summary: string | null;
  draftMessage: string;
  sourceUrl: string | null;
}

// ============================================================================
// Action Parser
// ============================================================================

/**
 * Parse a user message to determine if it's an approval action.
 *
 * Matches:
 *   - "GO" / "go" / "Go" / "go!" / "GO 🚀"  → { kind: "go" }
 *   - "SKIP" / "skip" / "pass" / "nah"        → { kind: "skip" }
 *   - "EDIT Hi John, I wanted to..."          → { kind: "edit", customMessage: "Hi John..." }
 *   - anything else                            → { kind: "none" }
 */
export function parseApprovalAction(text: string): ApprovalAction {
  const trimmed = text.trim();
  const lower = trimmed.toLowerCase();

  // GO patterns
  if (/^go[\s!🚀✅]*$/i.test(trimmed)) {
    return { kind: "go" };
  }

  // SKIP / PASS / NAH patterns
  if (/^(skip|pass|nah|no|dismiss)[\s!]*$/i.test(trimmed)) {
    return { kind: "skip" };
  }

  // EDIT pattern: "EDIT <custom message>"
  const editMatch = trimmed.match(/^edit\s+(.+)$/is);
  if (editMatch) {
    return { kind: "edit", customMessage: editMatch[1].trim() };
  }

  return { kind: "none" };
}

// ============================================================================
// Pending Lead Lookup
// ============================================================================

/**
 * Find the most recent lead with pending_approval = true for this user.
 */
export async function findPendingLead(userId: string): Promise<PendingLead | null> {
  const admin = getSupabaseAdminClient();

  const { data: lead, error } = await admin
    .from("leads")
    .select("id, contact_name, contact_company, contact_channel, contact_channel_uid, score, summary, metadata")
    .eq("user_id", userId)
    .eq("status", "new")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error || !lead) return null;

  // Check if this lead has pending_approval in metadata
  const meta = (lead.metadata ?? {}) as Record<string, unknown>;
  if (!meta.pending_approval) return null;

  return {
    id: lead.id,
    contactName: lead.contact_name,
    contactCompany: lead.contact_company,
    contactChannel: lead.contact_channel,
    contactChannelUid: lead.contact_channel_uid,
    score: lead.score,
    summary: lead.summary,
    draftMessage: (meta.draft_message as string) ?? "",
    sourceUrl: (meta.signal_source_url as string) ?? null,
  };
}

// ============================================================================
// Approval Actions
// ============================================================================

/**
 * Handle "GO" — simulate outreach and move lead to "contacted".
 */
async function handleGoAction(
  ctx: PingFlowContext,
  lead: PendingLead,
): Promise<void> {
  const admin = getSupabaseAdminClient();

  // 1. Simulate outreach (in production, this would actually send via email/Telegram/LinkedIn)
  console.log(`[ApprovalLoop] Simulating outreach to ${lead.contactName}: "${lead.draftMessage.slice(0, 60)}..."`);

  // 2. Update lead status to "contacted"
  const { error } = await admin
    .from("leads")
    .update({
      status: "contacted" as const,
      last_contacted_at: new Date().toISOString(),
      next_followup_at: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString(), // 3 days from now
      metadata: {
        pending_approval: false,
        draft_message: lead.draftMessage,
        outreach_sent_at: new Date().toISOString(),
        outreach_method: "simulated", // Change to "telegram" / "email" in production
      },
    })
    .eq("id", lead.id);

  if (error) {
    console.error("[ApprovalLoop] Failed to update lead:", error.message);
    await ctx.reply("❌ Something went wrong updating the lead. Please try again.");
    return;
  }

  // 3. Store an outreach memory
  const userId = ctx.session.userId;
  if (userId) {
    await admin.from("memory").insert({
      user_id: userId,
      content: `Sent outreach to ${lead.contactName}${lead.contactCompany ? ` at ${lead.contactCompany}` : ""}: "${lead.draftMessage.slice(0, 100)}..."`,
      memory_type: "context" as const,
      source: "system" as const,
      importance: 6,
    });
  }

  // 4. Confirm to user
  await ctx.reply(
    `✅ *Outreach sent!*\n\n` +
      `📤 Contacted: *${escapeMarkdown(lead.contactName)}*${lead.contactCompany ? ` (${escapeMarkdown(lead.contactCompany)})` : ""}\n` +
      `📝 Message: _"${escapeMarkdown(lead.draftMessage.slice(0, 120))}..."_\n\n` +
      `📅 Follow-up scheduled in 3 days\n` +
      `🔄 Lead status: \`new\` → \`contacted\`\n\n` +
      `_Note: Outreach simulated in demo mode. In production, this sends via the configured channel._`,
    { parse_mode: "Markdown" },
  ).catch(() =>
    ctx.reply(
      `✅ Outreach sent to ${lead.contactName}! Lead moved to "contacted". Follow-up in 3 days.`,
    ),
  );
}

/**
 * Handle "SKIP" — archive the lead.
 */
async function handleSkipAction(
  ctx: PingFlowContext,
  lead: PendingLead,
): Promise<void> {
  const admin = getSupabaseAdminClient();

  const { error } = await admin
    .from("leads")
    .update({
      status: "archived" as const,
      closed_at: new Date().toISOString(),
      metadata: {
        pending_approval: false,
        skipped_at: new Date().toISOString(),
        skip_reason: "user_dismissed",
      },
    })
    .eq("id", lead.id);

  if (error) {
    console.error("[ApprovalLoop] Failed to archive lead:", error.message);
    await ctx.reply("❌ Something went wrong. Please try again.");
    return;
  }

  await ctx.reply(
    `⏭ Lead *${escapeMarkdown(lead.contactName)}* dismissed and archived.\n\n` +
      `I'll keep scanning for better matches.`,
    { parse_mode: "Markdown" },
  ).catch(() =>
    ctx.reply(`Lead ${lead.contactName} dismissed.`),
  );
}

/**
 * Handle "EDIT <message>" — update the draft and re-prompt for approval.
 */
async function handleEditAction(
  ctx: PingFlowContext,
  lead: PendingLead,
  customMessage: string,
): Promise<void> {
  const admin = getSupabaseAdminClient();

  const { error } = await admin
    .from("leads")
    .update({
      metadata: {
        draft_message: customMessage,
        pending_approval: true,
        signal_source_url: lead.sourceUrl,
        edited_at: new Date().toISOString(),
      },
    })
    .eq("id", lead.id);

  if (error) {
    console.error("[ApprovalLoop] Failed to update draft:", error.message);
    await ctx.reply("❌ Something went wrong updating the draft. Please try again.");
    return;
  }

  await ctx.reply(
    `📝 *Draft updated!*\n\n` +
      `👤 To: *${escapeMarkdown(lead.contactName)}*${lead.contactCompany ? ` (${escapeMarkdown(lead.contactCompany)})` : ""}\n` +
      `📝 New draft:\n_"${escapeMarkdown(customMessage.slice(0, 300))}${customMessage.length > 300 ? "..." : ""}"_\n\n` +
      `Reply *GO* to send, or *SKIP* to dismiss.`,
    { parse_mode: "Markdown" },
  ).catch(() =>
    ctx.reply(
      `Draft updated for ${lead.contactName}. Reply GO to send or SKIP to dismiss.`,
    ),
  );
}

// ============================================================================
// Main Middleware Entry Point
// ============================================================================

/**
 * Process a potential approval action from a user message.
 *
 * Returns `true` if the message was consumed as an approval action
 * (so the normal message handler should skip it), or `false` if
 * it wasn't an approval command.
 *
 * This is designed to be called from handlers.ts BEFORE the normal
 * AI message loop, acting as a lightweight state-machine intercept.
 */
export async function processApprovalAction(
  ctx: PingFlowContext,
  text: string,
): Promise<boolean> {
  const userId = ctx.session.userId;
  if (!userId) return false;

  // 1. Parse the action
  const action = parseApprovalAction(text);
  if (action.kind === "none") return false;

  // 2. Find pending lead
  const pendingLead = await findPendingLead(userId);
  if (!pendingLead) {
    // User said GO/SKIP but there's no pending lead
    // Don't consume the message — let it flow to the normal handler
    return false;
  }

  // 3. Execute the action
  switch (action.kind) {
    case "go":
      await handleGoAction(ctx, pendingLead);
      return true;

    case "skip":
      await handleSkipAction(ctx, pendingLead);
      return true;

    case "edit":
      await handleEditAction(ctx, pendingLead, action.customMessage);
      return true;

    default:
      return false;
  }
}

// ============================================================================
// Helpers
// ============================================================================

function escapeMarkdown(text: string): string {
  return text.replace(/([_*\[\]()~`>#+\-=|{}.!])/g, "\\$1");
}
