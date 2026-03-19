/**
 * Ping Flow — Shared Types
 *
 * Central type definitions used across the grammY Telegram bridge,
 * Supabase stores, and the AI agent layer.
 *
 * @module pingflow/types
 */

import type { Context, SessionFlavor } from "grammy";

// ============================================================================
// Session data persisted per-chat in grammY's session middleware
// ============================================================================

export interface PingFlowSessionData {
  /** Supabase user UUID (set after first message / registration) */
  userId: string | null;
  /** Supabase session UUID for this chat */
  sessionId: string | null;
  /** Session key used in the sessions table */
  sessionKey: string | null;
  /** Current AI model override (null = use user default) */
  model: string | null;
  /** Current thinking level override */
  thinkingLevel: string | null;
  /** Onboarding wizard step */
  onboardingStep: string | null;
  /** Number of messages in this conversation (for quick access) */
  messageCount: number;
  /** ISO timestamp of last activity */
  lastActiveAt: string | null;
}

export const EMPTY_SESSION: PingFlowSessionData = {
  userId: null,
  sessionId: null,
  sessionKey: null,
  model: null,
  thinkingLevel: null,
  onboardingStep: null,
  messageCount: 0,
  lastActiveAt: null,
};

// ============================================================================
// grammY Context augmented with session flavor
// ============================================================================

export type PingFlowContext = Context & SessionFlavor<PingFlowSessionData>;

// ============================================================================
// AI Agent request / response
// ============================================================================

export interface AgentRequest {
  userId: string;
  sessionId: string;
  message: string;
  attachments?: AgentAttachment[];
  model?: string;
  thinkingLevel?: string;
  systemPrompt?: string;
  memoryContext?: string[];
}

export interface AgentAttachment {
  type: "photo" | "document" | "voice" | "video" | "audio" | "sticker" | "location";
  url?: string;
  mimeType?: string;
  fileId?: string;
  caption?: string;
}

export interface AgentResponse {
  text: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  costUsd: number;
  /** Memories the AI wants to store */
  memoriesToStore?: Array<{
    content: string;
    type: "fact" | "preference" | "instruction" | "summary" | "context" | "relationship" | "feedback";
    importance: number;
  }>;
  /** Lead signal detected */
  leadSignal?: {
    contactName: string;
    summary: string;
    score: number;
  } | null;
}

// ============================================================================
// Bot configuration
// ============================================================================

export interface PingFlowBotConfig {
  /** Telegram Bot API token from @BotFather */
  token: string;
  /** Supabase project URL */
  supabaseUrl: string;
  /** Supabase anon key */
  supabaseAnonKey: string;
  /** Supabase service role key */
  supabaseServiceRoleKey: string;
  /** Anthropic API key for Claude */
  anthropicApiKey: string;
  /** Optional: webhook URL (if not set, uses long polling) */
  webhookUrl?: string;
  /** Optional: webhook secret */
  webhookSecret?: string;
  /** Optional: webhook port (default 8787) */
  webhookPort?: number;
  /** Optional: default AI model */
  defaultModel?: string;
  /** Optional: default thinking level */
  defaultThinkingLevel?: string;
  /** Optional: daily message limit per user */
  dailyMessageLimit?: number;
  /** Optional: admin Telegram numeric user ID (for health alerts) */
  adminTelegramId?: number;
}
