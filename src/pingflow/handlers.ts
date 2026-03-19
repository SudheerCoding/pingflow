/**
 * Ping Flow — Core Message Handlers
 *
 * Handles all non-command messages:
 * - Text messages → AI agent
 * - Photos / documents → AI with attachments
 * - Voice messages → transcription → AI
 * - Callback queries (inline buttons)
 *
 * Orchestrates the full loop:
 *   Telegram → Supabase session/message save → AI agent → response →
 *   save AI message → update usage tracking → update memory → reply
 *
 * @module pingflow/handlers
 */

import type { Bot } from "grammy";
import type { PingFlowContext } from "./types.js";
import { getSupabaseAdminClient } from "../supabase/client.js";
import { processApprovalAction } from "./skills/approval-loop.js";
import { consumeCredits, hasCredits, getCreditSummary, buildCreditStatusMessage } from "./services/credits.js";

// ============================================================================
// Handler Registration
// ============================================================================

export function registerCoreHandlers(bot: Bot<PingFlowContext>): void {
  // ── Text messages ──────────────────────────────────────────────────────
  bot.on("message:text", async (ctx) => {
    const text = ctx.message.text;
    if (!text || text.startsWith("/")) return; // commands handled elsewhere

    // ── Sprint 2: Draft Approval Loop intercept ──────────────────────────
    // Check if this message is a GO/SKIP/EDIT reply to a pending lead.
    // If consumed, skip the normal AI message loop.
    const consumed = await processApprovalAction(ctx, text);
    if (consumed) return;

    await handleUserMessage(ctx, text);
  });

  // ── Photos ─────────────────────────────────────────────────────────────
  bot.on("message:photo", async (ctx) => {
    const caption = ctx.message.caption ?? "What do you see in this image?";
    const photo = ctx.message.photo;
    const largest = photo[photo.length - 1];

    // Get file URL from Telegram
    const file = await ctx.api.getFile(largest.file_id);
    const fileUrl = file.file_path
      ? `https://api.telegram.org/file/bot${ctx.api.token}/${file.file_path}`
      : undefined;

    await handleUserMessage(ctx, caption, [
      {
        type: "photo" as const,
        fileId: largest.file_id,
        url: fileUrl,
        caption,
      },
    ]);
  });

  // ── Documents ──────────────────────────────────────────────────────────
  bot.on("message:document", async (ctx) => {
    const doc = ctx.message.document;
    const caption = ctx.message.caption ?? `File: ${doc.file_name ?? "document"}`;

    const file = await ctx.api.getFile(doc.file_id);
    const fileUrl = file.file_path
      ? `https://api.telegram.org/file/bot${ctx.api.token}/${file.file_path}`
      : undefined;

    await handleUserMessage(ctx, caption, [
      {
        type: "document" as const,
        fileId: doc.file_id,
        url: fileUrl,
        mimeType: doc.mime_type ?? undefined,
        caption,
      },
    ]);
  });

  // ── Voice messages ─────────────────────────────────────────────────────
  bot.on("message:voice", async (ctx) => {
    // For now, acknowledge and pass a note to the AI
    await ctx.reply("🎤 Voice messages will be supported soon. Please send text for now.");
  });

  // ── Callback queries (inline button presses) ──────────────────────────
  bot.on("callback_query:data", async (ctx) => {
    const data = ctx.callbackQuery.data;
    await ctx.answerCallbackQuery();

    // ── Sprint 3: Lead action inline buttons ──────────────────────────
    if (data.startsWith("lead:")) {
      await handleLeadInlineAction(ctx, data);
      return;
    }

    // Model selection buttons
    if (data.startsWith("model:")) {
      const model = data.slice(6);
      ctx.session.model = model;
      if (ctx.session.userId) {
        const admin = getSupabaseAdminClient();
        await admin
          .from("user_settings")
          .update({ default_model: model })
          .eq("user_id", ctx.session.userId);
      }
      await ctx.editMessageText(`✅ Model switched to: \`${model}\``, {
        parse_mode: "Markdown",
      });
    }

    // Thinking level buttons
    if (data.startsWith("think:")) {
      const level = data.slice(6);
      ctx.session.thinkingLevel = level;
      if (ctx.session.userId) {
        const admin = getSupabaseAdminClient();
        await admin
          .from("user_settings")
          .update({ default_thinking_level: level })
          .eq("user_id", ctx.session.userId);
      }
      await ctx.editMessageText(`✅ Thinking level set to: \`${level}\``, {
        parse_mode: "Markdown",
      });
    }
  });
}

// ============================================================================
// Lead Inline Action Handler (Sprint 3)
// ============================================================================

async function handleLeadInlineAction(
  ctx: PingFlowContext,
  callbackData: string,
): Promise<void> {
  // Format: lead:action:leadId
  const parts = callbackData.split(":");
  if (parts.length < 3) return;

  const action = parts[1]; // go, skip, edit
  const leadId = parts.slice(2).join(":"); // handle UUIDs with colons
  const userId = ctx.session.userId;
  if (!userId) {
    await ctx.reply("Please /start first.");
    return;
  }

  const admin = getSupabaseAdminClient();

  // Fetch the lead
  const { data: lead, error } = await admin
    .from("leads")
    .select("id, contact_name, contact_company, score, summary, metadata")
    .eq("id", leadId)
    .eq("user_id", userId)
    .maybeSingle();

  if (error || !lead) {
    await ctx.reply("Lead not found or already processed.");
    return;
  }

  const meta = (lead.metadata ?? {}) as Record<string, unknown>;
  const draftMessage = (meta.draft_message as string) ?? "";

  switch (action) {
    case "go": {
      // Simulate outreach and update lead
      await admin
        .from("leads")
        .update({
          status: "contacted" as const,
          last_contacted_at: new Date().toISOString(),
          next_followup_at: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString(),
          metadata: {
            ...meta,
            pending_approval: false,
            outreach_sent_at: new Date().toISOString(),
            outreach_method: "simulated",
          },
        })
        .eq("id", leadId);

      // Store memory
      await admin.from("memory").insert({
        user_id: userId,
        content: `Sent outreach to ${lead.contact_name}${lead.contact_company ? ` at ${lead.contact_company}` : ""}: "${draftMessage.slice(0, 100)}..."`,
        memory_type: "context" as const,
        source: "system" as const,
        importance: 6,
      });

      // Update the message to show it was actioned
      try {
        await ctx.editMessageText(
          `✅ *Outreach sent to ${escapeMarkdown(lead.contact_name)}!*\n\n` +
          `📤 Message: _"${escapeMarkdown(draftMessage.slice(0, 120))}..."_\n` +
          `📅 Follow-up scheduled in 3 days\n` +
          `🔄 Status: \`new\` → \`contacted\``,
          { parse_mode: "Markdown" },
        );
      } catch {
        await ctx.reply(
          `✅ Outreach sent to ${lead.contact_name}! Follow-up in 3 days.`,
        );
      }
      break;
    }

    case "skip": {
      await admin
        .from("leads")
        .update({
          status: "archived" as const,
          closed_at: new Date().toISOString(),
          metadata: {
            ...meta,
            pending_approval: false,
            skipped_at: new Date().toISOString(),
            skip_reason: "user_dismissed",
          },
        })
        .eq("id", leadId);

      try {
        await ctx.editMessageText(
          `⏭️ Lead *${escapeMarkdown(lead.contact_name)}* dismissed.\n\n_I'll keep scanning for better matches._`,
          { parse_mode: "Markdown" },
        );
      } catch {
        await ctx.reply(`Lead ${lead.contact_name} dismissed.`);
      }
      break;
    }

    case "edit": {
      // Prompt user to send their custom message
      await ctx.reply(
        `✏️ *Edit outreach for ${escapeMarkdown(lead.contact_name)}*\n\n` +
        `Current draft:\n_"${escapeMarkdown(draftMessage.slice(0, 200))}"_\n\n` +
        `Reply with \`EDIT <your custom message>\` to update the draft.`,
        { parse_mode: "Markdown" },
      ).catch(() =>
        ctx.reply(
          `To edit the outreach for ${lead.contact_name}, reply with: EDIT <your message>`,
        ),
      );
      break;
    }
  }
}

function escapeMarkdown(text: string): string {
  return text.replace(/([_*\[\]()~`>#+\-=|{}.!])/g, "\\$1");
}

// ============================================================================
// Core Message Processing Loop
// ============================================================================

type Attachment = {
  type: "photo" | "document" | "voice" | "video" | "audio" | "sticker" | "location";
  url?: string;
  mimeType?: string;
  fileId?: string;
  caption?: string;
};

async function handleUserMessage(
  ctx: PingFlowContext,
  text: string,
  attachments?: Attachment[],
): Promise<void> {
  const userId = ctx.session.userId;
  if (!userId) {
    await ctx.reply("Please send /start first to set up your account.");
    return;
  }

  const admin = getSupabaseAdminClient();

  // ── 1. Ensure session exists in Supabase ───────────────────────────────
  let sessionId = ctx.session.sessionId;
  const chatId = ctx.chat?.id ?? ctx.from?.id ?? 0;
  const sessionKey = ctx.session.sessionKey ?? `telegram:${ctx.from?.id}:${chatId}`;

  if (!sessionId) {
    // Try to find existing session
    const { data: existing } = await admin
      .from("sessions")
      .select("id")
      .eq("session_key", sessionKey)
      .maybeSingle();

    if (existing) {
      sessionId = existing.id;
    } else {
      // Create new session
      const { data: newSession, error } = await admin
        .from("sessions")
        .insert({
          user_id: userId,
          session_key: sessionKey,
          channel: "telegram",
          channel_user_id: String(ctx.from?.id ?? ""),
          thread_id: ctx.message?.message_thread_id ? String(ctx.message.message_thread_id) : null,
          model: ctx.session.model,
          thinking_level: ctx.session.thinkingLevel,
        })
        .select("id")
        .single();

      if (error || !newSession) {
        console.error("[PingFlow] Failed to create session:", error?.message);
        await ctx.reply("Something went wrong creating your session. Please try /new.");
        return;
      }
      sessionId = newSession.id;
    }
    ctx.session.sessionId = sessionId;
  }

  // ── 2. Save user message to messages table ─────────────────────────────
  await admin.from("messages").insert({
    session_id: sessionId,
    user_id: userId,
    role: "user",
    content: text,
    channel: "telegram",
    channel_message_id: ctx.message?.message_id ? String(ctx.message.message_id) : null,
    attachments: attachments ? JSON.parse(JSON.stringify(attachments)) : undefined,
  });

  ctx.session.messageCount++;

  // ── 3. Send "typing" indicator ─────────────────────────────────────────
  await ctx.replyWithChatAction("typing");

  // ── 4. Retrieve relevant memories for context ──────────────────────────
  // (This would use vector search in production — simplified for now)
  const { data: memories } = await admin
    .from("memory")
    .select("content")
    .eq("user_id", userId)
    .eq("is_active", true)
    .order("importance", { ascending: false })
    .limit(5);

  const memoryContext = memories?.map((m) => m.content) ?? [];

  // ── 5. Call AI agent (placeholder — integrates with existing agent system) ──
  const aiResponse = await callAIAgent({
    userId,
    sessionId,
    message: text,
    memoryContext,
    model: ctx.session.model ?? undefined,
    thinkingLevel: ctx.session.thinkingLevel ?? undefined,
  });

  // ── 6. Save AI response to messages table ──────────────────────────────
  await admin.from("messages").insert({
    session_id: sessionId,
    user_id: userId,
    role: "assistant",
    content: aiResponse.text,
    channel: "telegram",
    model: aiResponse.model,
    token_count: aiResponse.inputTokens + aiResponse.outputTokens,
    thinking_tokens: aiResponse.thinkingTokens,
    cost_usd: aiResponse.costUsd,
  });

  // ── 7. Update usage tracking (via SQL function for atomicity) ──────────
  await admin.rpc("upsert_daily_usage", {
    p_user_id: userId,
    p_input_tokens: aiResponse.inputTokens,
    p_output_tokens: aiResponse.outputTokens,
    p_cost_usd: aiResponse.costUsd,
    p_model: aiResponse.model,
  });

  // ── 8. Increment user aggregate stats ──────────────────────────────────
  await admin.rpc("increment_user_stats", {
    p_user_id: userId,
    p_messages: 1,
    p_tokens: aiResponse.inputTokens + aiResponse.outputTokens,
    p_cost_usd: aiResponse.costUsd,
  });

  // ── 9. Store any memories the AI extracted ─────────────────────────────
  if (aiResponse.memoriesToStore?.length) {
    const memoryRows = aiResponse.memoriesToStore.map((m) => ({
      user_id: userId,
      content: m.content,
      memory_type: m.type as string,
      source: "ai_extracted" as const,
      importance: m.importance,
      session_id: sessionId,
    }));
    await admin.from("memory").insert(memoryRows);
  }

  // ── 10. Capture lead signals ───────────────────────────────────────────
  if (aiResponse.leadSignal) {
    const signal = aiResponse.leadSignal;
    await admin.rpc("upsert_lead", {
      p_user_id: userId,
      p_contact_name: signal.contactName,
      p_contact_channel: "telegram",
      p_contact_channel_uid: String(ctx.from?.id ?? ""),
      p_source: "telegram_dm",
      p_summary: signal.summary,
      p_score: signal.score,
      p_session_id: sessionId,
    });
  }

  // ── 11. Update session metadata ────────────────────────────────────────
  await admin
    .from("sessions")
    .update({
      message_count: ctx.session.messageCount,
      last_active_at: new Date().toISOString(),
      last_channel: "telegram",
      last_to: String(chatId),
    })
    .eq("id", sessionId);

  ctx.session.lastActiveAt = new Date().toISOString();

  // ── 12. Send response to user ──────────────────────────────────────────
  // Split long messages (Telegram limit: 4096 chars)
  const MAX_TG_LEN = 4000;
  const responseText = aiResponse.text;

  if (responseText.length <= MAX_TG_LEN) {
    await ctx.reply(responseText, { parse_mode: "Markdown" }).catch(() =>
      // Fallback: send without Markdown if parsing fails
      ctx.reply(responseText),
    );
  } else {
    // Split into chunks
    const chunks: string[] = [];
    let remaining = responseText;
    while (remaining.length > 0) {
      if (remaining.length <= MAX_TG_LEN) {
        chunks.push(remaining);
        break;
      }
      // Try to split at a newline
      let splitAt = remaining.lastIndexOf("\n", MAX_TG_LEN);
      if (splitAt < MAX_TG_LEN / 2) splitAt = MAX_TG_LEN;
      chunks.push(remaining.slice(0, splitAt));
      remaining = remaining.slice(splitAt);
    }

    for (const chunk of chunks) {
      await ctx.reply(chunk, { parse_mode: "Markdown" }).catch(() => ctx.reply(chunk));
    }
  }
}

// ============================================================================
// AI Agent Integration (placeholder)
// ============================================================================

interface AIAgentParams {
  userId: string;
  sessionId: string;
  message: string;
  memoryContext: string[];
  model?: string;
  thinkingLevel?: string;
}

interface AIAgentResult {
  text: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  costUsd: number;
  memoriesToStore?: Array<{
    content: string;
    type: "fact" | "preference" | "instruction" | "summary" | "context" | "relationship" | "feedback";
    importance: number;
  }>;
  leadSignal?: {
    contactName: string;
    summary: string;
    score: number;
  } | null;
}

/**
 * Call the AI agent.
 *
 * This is a placeholder that returns a simple echo response.
 * In production, this wires into the existing OpenClaw agent system
 * (pi-embedded-runner) or a direct Anthropic API call.
 *
 * TODO: Wire to real agent system in Sprint 2
 */
async function callAIAgent(params: AIAgentParams): Promise<AIAgentResult> {
  const model = params.model ?? "anthropic/claude-sonnet-4-20250514";

  // Build a simple context-aware response for testing
  const memoryNote =
    params.memoryContext.length > 0
      ? `\n\n[${params.memoryContext.length} memories available for context]`
      : "";

  return {
    text:
      `🤖 *Echo Mode* (AI agent wiring in Sprint 2)\n\n` +
      `You said: "${params.message}"${memoryNote}\n\n` +
      `Model: \`${model}\`\n` +
      `Session: \`${params.sessionId.slice(0, 8)}...\``,
    model,
    inputTokens: Math.ceil(params.message.length / 4),
    outputTokens: 50,
    thinkingTokens: 0,
    costUsd: 0.0001,
    memoriesToStore: [],
    leadSignal: null,
  };
}
