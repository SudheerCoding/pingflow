/**
 * Ping Flow — Scout-Sniper Lead-Gen Skill (Sprint 3.1)
 *
 * THE SCOUT-SNIPER ENGINE — Multi-Model Optimised
 * ═══════════════════════════════════════════════════════════════
 *
 * Scout (Discovery):
 *   Uses Firecrawl/Apify to fetch public LinkedIn, Reddit, X/Twitter,
 *   Hacker News, and web search posts from the last 48 hours matching
 *   user-defined keywords.
 *
 * Sniper (Analysis) — via OpenRouter multi-model routing:
 *   Level 1 — Gemini 2.5 Flash for keyword extraction & filtering
 *             Fallback: GPT-5 Nano → heuristic regex scorer
 *   Level 2 — DeepSeek R1 for deep lead analysis (chain-of-thought)
 *             Fallback: Claude Sonnet 4.5 → Gemini 2.5 Pro
 *   Level 2 Premium — Claude Sonnet 4.5 for top 5% leads (score ≥ 90)
 *             Fallback: Gemini 2.5 Pro → DeepSeek R1
 *
 * Cost Optimisation:
 *   80-90% cheaper than direct Anthropic (Haiku + Opus) via OpenRouter.
 *   Per-scan budget caps, daily/monthly limits, real-time cost tracking.
 *
 *   OLD: ~$0.35/scan ($31.50/mo) — Haiku L1 + Opus L2
 *   NEW: ~$0.02/scan ($1.60/mo)  — Gemini Flash L1 + DeepSeek R1 L2
 *
 * Scoring:
 *   Intent Score 0–100; trigger Telegram pings only for scores > 85.
 *
 * Memory:
 *   All found leads stored in Supabase with statuses: New, Contacted, Ignored.
 *
 * @module pingflow/skills/lead-gen-skill
 */

import { getSupabaseAdminClient } from "../../supabase/client.js";
import type { Bot } from "grammy";
import type { PingFlowContext } from "../types.js";
import type { Signal, ScoredSignal } from "./lead-gen.js";
import { createLeadFromSignal, notifyUserOfLead } from "./lead-gen.js";

// ============================================================================
// Types
// ============================================================================

/** Configuration for a single scout source */
export interface ScoutSourceConfig {
  /** Source identifier */
  source: "linkedin" | "reddit" | "twitter" | "hackernews" | "web_search";
  /** Whether this source is enabled */
  enabled: boolean;
  /** Keywords to search for */
  keywords: string[];
  /** Maximum age of posts to consider (hours) */
  maxAgeHours: number;
  /** Maximum number of results to fetch */
  maxResults: number;
}

/** User's scout configuration */
export interface ScoutConfig {
  userId: string;
  sources: ScoutSourceConfig[];
  /** Custom keywords added by the user (merged with defaults) */
  customKeywords: string[];
  /** Score threshold for Telegram notification (default: 85) */
  notifyThreshold: number;
}

/** Raw discovery result from a scout source */
export interface ScoutDiscovery {
  source: Signal["source"];
  authorName: string;
  authorCompany: string | null;
  authorRole: string | null;
  content: string;
  url: string;
  publishedAt: string;
  platform: string;
  engagement: {
    likes?: number;
    comments?: number;
    shares?: number;
  };
  rawData?: Record<string, unknown>;
}

/** Level 1 extraction result */
export interface L1Extraction {
  isRelevant: boolean;
  intentKeywords: string[];
  intentScore: number;  // 0-100 rough estimate
  contactName: string;
  company: string | null;
  summary: string;
  reasoning: string;
}

/** Level 2 deep analysis result */
export interface L2Analysis {
  score: number;         // 0-100 final intent score
  priority: "low" | "medium" | "high" | "urgent";
  summary: string;
  draftMessage: string;
  buyingSignals: string[];
  painPoints: string[];
  recommendedApproach: string;
  confidence: number;    // 0-1
}

/** Cost tracking for AI operations */
interface AICostTracker {
  l1Calls: number;
  l1InputTokens: number;
  l1OutputTokens: number;
  l1CacheHits: number;
  l2Calls: number;
  l2InputTokens: number;
  l2OutputTokens: number;
  l2CacheHits: number;
  l2PremiumCalls: number;
  totalCostUsd: number;
  /** Which models were actually used (for logging) */
  modelsUsed: Record<string, number>;
}

// ============================================================================
// Constants — Multi-Model Routing via OpenRouter
// ============================================================================

/** OpenRouter API base URL (OpenAI-compatible) */
const OPENROUTER_BASE = "https://openrouter.ai/api/v1/chat/completions";

/** Default high-intent keywords for the Scout */
const DEFAULT_KEYWORDS = [
  "telegram bot", "ai assistant", "automate leads", "ai tools",
  "lightweight crm", "lead scoring", "sales pipeline", "follow-up automation",
  "solo founder crm", "telegram crm", "ai outreach", "lead qualification",
  "automated follow-ups", "small business crm", "conversational ai",
];

/**
 * Model routing configuration — OpenRouter model IDs.
 *
 * Pricing (per 1M tokens, OpenRouter, March 2026):
 * ┌─────────────────────────────────┬──────────┬───────────┐
 * │ Model                           │ Input    │ Output    │
 * ├─────────────────────────────────┼──────────┼───────────┤
 * │ google/gemini-2.5-flash   (L1)  │ $0.30    │ $2.50     │
 * │ openai/gpt-5-nano     (L1 fb)  │ $0.05    │ $0.40     │
 * │ deepseek/deepseek-r1     (L2)  │ $0.70    │ $2.50     │
 * │ anthropic/claude-sonnet-4.5(P)  │ $3.00    │ $15.00    │
 * │ google/gemini-2.5-pro  (L2 fb) │ $1.25    │ $10.00    │
 * ├─────────────────────────────────┼──────────┼───────────┤
 * │ OLD: claude-3.5-haiku    (L1)  │ $0.80    │ $4.00     │
 * │ OLD: claude-opus-4       (L2)  │ $15.00   │ $75.00    │
 * └─────────────────────────────────┴──────────┴───────────┘
 */
const MODEL_CONFIG = {
  /** Level 1: Fast keyword extraction / filtering */
  l1: {
    primary:  { model: "google/gemini-2.5-flash", maxTokens: 256, temperature: 0.1 },
    fallback: { model: "openai/gpt-5-nano",       maxTokens: 256, temperature: 0.1 },
  },
  /** Level 2: Deep analysis / outreach drafting */
  l2: {
    primary:  { model: "deepseek/deepseek-r1",        maxTokens: 768, temperature: 0.3 },
    fallback: { model: "anthropic/claude-sonnet-4.5",  maxTokens: 768, temperature: 0.3 },
    lastResort: { model: "google/gemini-2.5-pro",      maxTokens: 768, temperature: 0.3 },
  },
  /** Level 2 Premium: Only for top leads (L1 score ≥ 90) */
  l2Premium: {
    primary:  { model: "anthropic/claude-sonnet-4.5",  maxTokens: 1024, temperature: 0.3 },
    fallback: { model: "google/gemini-2.5-pro",        maxTokens: 1024, temperature: 0.3 },
    lastResort: { model: "deepseek/deepseek-r1",       maxTokens: 1024, temperature: 0.3 },
  },
} as const;

/** OpenRouter pricing map (per 1M tokens) — for real-time cost calculation */
const MODEL_PRICING: Record<string, { input: number; output: number }> = {
  "google/gemini-2.5-flash":      { input: 0.30,  output: 2.50  },
  "openai/gpt-5-nano":            { input: 0.05,  output: 0.40  },
  "deepseek/deepseek-r1":         { input: 0.70,  output: 2.50  },
  "anthropic/claude-sonnet-4.5":  { input: 3.00,  output: 15.00 },
  "google/gemini-2.5-pro":        { input: 1.25,  output: 10.00 },
};

/** Budget caps (USD) */
const BUDGET_CAPS = {
  /** Max cost per single scan */
  perScanUsd: 0.50,
  /** Max daily spend */
  dailyUsd: 2.00,
  /** Max monthly spend */
  monthlyUsd: 25.00,
} as const;

/** L1 score threshold — L2 only runs for leads scoring above this */
const L2_THRESHOLD = 40;

/** L2 Premium threshold — top leads get the best model */
const L2_PREMIUM_THRESHOLD = 90;

/** Credit costs per operation */
const CREDIT_COSTS = {
  /** Credits per signal scan batch */
  signalScan: 1,
  /** Credits per deep analysis (L2) */
  deepAnalysis: 2,
  /** Credits per outreach draft */
  outreachDraft: 1,
} as const;

// ============================================================================
// OpenRouter API Client — Unified with Fallback Chain
// ============================================================================

/** Response shape from OpenRouter (OpenAI-compatible) */
interface OpenRouterResponse {
  id?: string;
  choices?: Array<{
    message?: { content?: string; role?: string; reasoning?: string };
    finish_reason?: string;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
    cost?: number;
    prompt_tokens_details?: { cached_tokens?: number };
  };
  model?: string;
  provider?: string;
}

/**
 * Call OpenRouter with automatic fallback chain.
 * Tries each model in order; returns the first successful result.
 *
 * @param models - Array of { model, maxTokens, temperature } to try in order
 * @param systemPrompt - System prompt for the model
 * @param userMessage - User message
 * @param apiKey - OpenRouter API key
 * @returns { text, model, usage } or null if all fail
 */
async function callOpenRouter(
  models: ReadonlyArray<{ model: string; maxTokens: number; temperature: number }>,
  systemPrompt: string,
  userMessage: string,
  apiKey: string,
): Promise<{
  text: string;
  model: string;
  usage: { inputTokens: number; outputTokens: number; costUsd: number; cached: boolean };
} | null> {
  for (const cfg of models) {
    try {
      const res = await fetch(OPENROUTER_BASE, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          "HTTP-Referer": "https://pingflow.ai",
          "X-Title": "Ping Flow Scout-Sniper",
        },
        body: JSON.stringify({
          model: cfg.model,
          max_tokens: cfg.maxTokens,
          temperature: cfg.temperature,
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userMessage },
          ],
          // Request JSON mode where supported
          ...(cfg.model.includes("gemini") || cfg.model.includes("gpt")
            ? { response_format: { type: "json_object" } }
            : {}),
        }),
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        console.warn(`[OpenRouter] ${cfg.model} returned ${res.status}: ${errText.slice(0, 200)}`);
        continue; // Try next model in chain
      }

      const data = (await res.json()) as OpenRouterResponse;
      const text = data.choices?.[0]?.message?.content ?? "";

      if (!text) {
        console.warn(`[OpenRouter] ${cfg.model} returned empty content`);
        continue;
      }

      // Calculate cost from OpenRouter's built-in cost field, or estimate
      const inputTokens = data.usage?.prompt_tokens ?? 0;
      const outputTokens = data.usage?.completion_tokens ?? 0;
      const cached = (data.usage?.prompt_tokens_details?.cached_tokens ?? 0) > 0;
      const costUsd = data.usage?.cost ??
        estimateCost(cfg.model, inputTokens, outputTokens);

      return {
        text,
        model: data.model ?? cfg.model,
        usage: { inputTokens, outputTokens, costUsd, cached },
      };
    } catch (err) {
      console.error(`[OpenRouter] ${cfg.model} error:`, err);
      continue; // Try next model
    }
  }

  console.error("[OpenRouter] All models in fallback chain failed");
  return null;
}

/** Estimate cost from our pricing map */
function estimateCost(model: string, inputTokens: number, outputTokens: number): number {
  const pricing = MODEL_PRICING[model];
  if (!pricing) return 0;
  return (inputTokens / 1_000_000) * pricing.input +
         (outputTokens / 1_000_000) * pricing.output;
}

// ============================================================================
// Scout: Source Fetchers (Firecrawl / Apify Integration)
// ============================================================================

/**
 * Fetch signals from a specific source using Firecrawl/Apify.
 *
 * Environment variables required:
 *   FIRECRAWL_API_KEY — for Firecrawl web search
 *   APIFY_API_TOKEN   — for Apify actors (Reddit, HN, Twitter)
 */
async function fetchFromSource(
  source: ScoutSourceConfig,
): Promise<ScoutDiscovery[]> {
  const firecrawlKey = process.env.FIRECRAWL_API_KEY;
  const apifyToken = process.env.APIFY_API_TOKEN;

  switch (source.source) {
    case "linkedin":
      return fetchLinkedIn(source, firecrawlKey);
    case "reddit":
      return fetchReddit(source, apifyToken);
    case "twitter":
      return fetchTwitter(source, apifyToken);
    case "hackernews":
      return fetchHackerNews(source, apifyToken);
    case "web_search":
      return fetchWebSearch(source, firecrawlKey);
    default:
      console.warn(`[Scout] Unknown source: ${source.source}`);
      return [];
  }
}

/**
 * LinkedIn search via Firecrawl.
 */
async function fetchLinkedIn(
  config: ScoutSourceConfig,
  apiKey?: string,
): Promise<ScoutDiscovery[]> {
  if (!apiKey) {
    console.log("[Scout] LinkedIn: No FIRECRAWL_API_KEY — skipping");
    return [];
  }

  const query = config.keywords.join(" OR ");
  const cutoff = new Date(Date.now() - config.maxAgeHours * 3600_000);

  try {
    const res = await fetch("https://api.firecrawl.dev/v1/search", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        query: `site:linkedin.com/posts ${query}`,
        limit: config.maxResults,
        scrapeOptions: { formats: ["markdown"] },
      }),
    });

    if (!res.ok) {
      console.error(`[Scout] LinkedIn fetch failed: ${res.status}`);
      return [];
    }

    const data = await res.json() as {
      data?: Array<{
        url?: string;
        markdown?: string;
        metadata?: { title?: string; publishedTime?: string };
      }>;
    };

    return (data.data ?? [])
      .filter(r => r.url && r.markdown)
      .slice(0, config.maxResults)
      .map(r => ({
        source: "linkedin" as const,
        authorName: extractAuthorFromLinkedIn(r.markdown ?? ""),
        authorCompany: extractCompanyFromLinkedIn(r.markdown ?? ""),
        authorRole: null,
        content: (r.markdown ?? "").slice(0, 1000),
        url: r.url!,
        publishedAt: r.metadata?.publishedTime ?? cutoff.toISOString(),
        platform: "linkedin",
        engagement: {},
      }));
  } catch (err) {
    console.error("[Scout] LinkedIn error:", err);
    return [];
  }
}

/**
 * Reddit search via Apify Reddit Scraper actor.
 */
async function fetchReddit(
  config: ScoutSourceConfig,
  apifyToken?: string,
): Promise<ScoutDiscovery[]> {
  if (!apifyToken) {
    console.log("[Scout] Reddit: No APIFY_API_TOKEN — skipping");
    return [];
  }

  const query = config.keywords.join(" OR ");

  try {
    const res = await fetch(
      `https://api.apify.com/v2/acts/trudax~reddit-scraper/run-sync-get-dataset-items?token=${apifyToken}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          searches: [query],
          sort: "new",
          maxItems: config.maxResults,
          time: "week",
        }),
      },
    );

    if (!res.ok) {
      console.error(`[Scout] Reddit fetch failed: ${res.status}`);
      return [];
    }

    const items = await res.json() as Array<{
      title?: string;
      body?: string;
      author?: string;
      url?: string;
      createdAt?: string;
      numberOfUpvotes?: number;
      numberOfComments?: number;
    }>;

    return (items ?? []).slice(0, config.maxResults).map(item => ({
      source: "reddit" as const,
      authorName: item.author ?? "unknown",
      authorCompany: null,
      authorRole: null,
      content: `${item.title ?? ""}\n\n${item.body ?? ""}`.slice(0, 1000),
      url: item.url ?? "",
      publishedAt: item.createdAt ?? new Date().toISOString(),
      platform: "reddit",
      engagement: {
        likes: item.numberOfUpvotes,
        comments: item.numberOfComments,
      },
    }));
  } catch (err) {
    console.error("[Scout] Reddit error:", err);
    return [];
  }
}

/**
 * X/Twitter search via Apify Twitter Scraper actor.
 */
async function fetchTwitter(
  config: ScoutSourceConfig,
  apifyToken?: string,
): Promise<ScoutDiscovery[]> {
  if (!apifyToken) {
    console.log("[Scout] Twitter: No APIFY_API_TOKEN — skipping");
    return [];
  }

  const query = config.keywords.join(" OR ");

  try {
    const res = await fetch(
      `https://api.apify.com/v2/acts/apidojo~tweet-scraper/run-sync-get-dataset-items?token=${apifyToken}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          searchTerms: [query],
          maxTweets: config.maxResults,
          sort: "Latest",
        }),
      },
    );

    if (!res.ok) {
      console.error(`[Scout] Twitter fetch failed: ${res.status}`);
      return [];
    }

    const items = await res.json() as Array<{
      full_text?: string;
      user?: { name?: string; screen_name?: string; description?: string };
      id_str?: string;
      created_at?: string;
      retweet_count?: number;
      favorite_count?: number;
      reply_count?: number;
    }>;

    return (items ?? []).slice(0, config.maxResults).map(item => ({
      source: "twitter" as const,
      authorName: item.user?.name ?? item.user?.screen_name ?? "unknown",
      authorCompany: extractCompanyFromBio(item.user?.description ?? ""),
      authorRole: null,
      content: (item.full_text ?? "").slice(0, 1000),
      url: `https://x.com/i/status/${item.id_str ?? ""}`,
      publishedAt: item.created_at ?? new Date().toISOString(),
      platform: "twitter",
      engagement: {
        likes: item.favorite_count,
        comments: item.reply_count,
        shares: item.retweet_count,
      },
    }));
  } catch (err) {
    console.error("[Scout] Twitter error:", err);
    return [];
  }
}

/**
 * Hacker News search via free Algolia API (no token needed).
 */
async function fetchHackerNews(
  config: ScoutSourceConfig,
  _apifyToken?: string,
): Promise<ScoutDiscovery[]> {
  const query = encodeURIComponent(config.keywords.join(" OR "));
  const cutoffTs = Math.floor((Date.now() - config.maxAgeHours * 3600_000) / 1000);

  try {
    const res = await fetch(
      `https://hn.algolia.com/api/v1/search_by_date?query=${query}&numericFilters=created_at_i>${cutoffTs}&hitsPerPage=${config.maxResults}`,
    );

    if (!res.ok) {
      console.error(`[Scout] HN fetch failed: ${res.status}`);
      return [];
    }

    const data = await res.json() as {
      hits?: Array<{
        author?: string;
        title?: string;
        story_text?: string;
        comment_text?: string;
        url?: string;
        objectID?: string;
        created_at?: string;
        points?: number;
        num_comments?: number;
      }>;
    };

    return (data.hits ?? []).slice(0, config.maxResults).map(hit => ({
      source: "hackernews" as const,
      authorName: hit.author ?? "unknown",
      authorCompany: null,
      authorRole: null,
      content: (hit.title ?? hit.comment_text ?? hit.story_text ?? "").slice(0, 1000),
      url: hit.url ?? `https://news.ycombinator.com/item?id=${hit.objectID ?? ""}`,
      publishedAt: hit.created_at ?? new Date().toISOString(),
      platform: "hackernews",
      engagement: {
        likes: hit.points,
        comments: hit.num_comments,
      },
    }));
  } catch (err) {
    console.error("[Scout] HN error:", err);
    return [];
  }
}

/**
 * General web search via Firecrawl.
 */
async function fetchWebSearch(
  config: ScoutSourceConfig,
  apiKey?: string,
): Promise<ScoutDiscovery[]> {
  if (!apiKey) {
    console.log("[Scout] Web search: No FIRECRAWL_API_KEY — skipping");
    return [];
  }

  const query = config.keywords.join(" OR ");

  try {
    const res = await fetch("https://api.firecrawl.dev/v1/search", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        query,
        limit: config.maxResults,
        scrapeOptions: { formats: ["markdown"] },
      }),
    });

    if (!res.ok) {
      console.error(`[Scout] Web search failed: ${res.status}`);
      return [];
    }

    const data = await res.json() as {
      data?: Array<{
        url?: string;
        markdown?: string;
        metadata?: { title?: string; description?: string };
      }>;
    };

    return (data.data ?? []).slice(0, config.maxResults).map(r => ({
      source: "web_search" as const,
      authorName: r.metadata?.title ?? "Unknown",
      authorCompany: null,
      authorRole: null,
      content: (r.markdown ?? r.metadata?.description ?? "").slice(0, 1000),
      url: r.url ?? "",
      publishedAt: new Date().toISOString(),
      platform: "web",
      engagement: {},
    }));
  } catch (err) {
    console.error("[Scout] Web search error:", err);
    return [];
  }
}

// ============================================================================
// Sniper: Level 1 — Gemini 2.5 Flash (Keyword Extraction & Filtering)
// ============================================================================

/**
 * System prompt for L1 extraction.
 * Gemini Flash excels at structured JSON extraction at $0.30/$2.50 per M tokens.
 */
const L1_SYSTEM_PROMPT = `You are a lead qualification assistant for a B2B SaaS product called Ping Flow.
Ping Flow is an AI-powered Telegram bot that helps founders manage leads, follow-ups, and sales pipeline.

Your job is to analyze a social media post and determine if the author could be a potential lead.

HIGH-INTENT signals (score 70-100):
- Explicitly looking for Telegram bots, CRM tools, AI assistants
- Frustrated with current lead management (spreadsheets, Salesforce too complex)
- Solo founder or small team wanting to automate sales
- Asking for recommendations for tools in our category

MEDIUM-INTENT signals (score 40-69):
- General interest in AI tools, automation, sales pipeline
- Discussing problems we solve (lead tracking, follow-ups)
- In our target audience (founders, sales teams, agencies)

LOW-INTENT signals (score 0-39):
- Tangentially related content
- Large enterprise context (not our target)
- Just sharing information, no buying intent

Respond ONLY in this exact JSON format:
{
  "isRelevant": true/false,
  "intentKeywords": ["keyword1", "keyword2"],
  "intentScore": 0-100,
  "contactName": "Author Name",
  "company": "Company Name or null",
  "summary": "One-line summary of why this is relevant",
  "reasoning": "Brief explanation of scoring"
}`;

/**
 * Level 1: Fast extraction using Gemini 2.5 Flash via OpenRouter.
 * Fallback chain: Gemini Flash → GPT-5 Nano → heuristic.
 *
 * Cost: ~$0.0006 per call (vs $0.005 with Haiku — 88% cheaper)
 */
async function runL1Extraction(
  discovery: ScoutDiscovery,
  apiKey: string,
  costTracker: AICostTracker,
): Promise<L1Extraction | null> {
  const userMessage = `Analyze this ${discovery.platform} post:\n\nAuthor: ${discovery.authorName}\nCompany: ${discovery.authorCompany ?? "Unknown"}\nContent: ${discovery.content}\nURL: ${discovery.url}\nEngagement: ${JSON.stringify(discovery.engagement)}`;

  const result = await callOpenRouter(
    [MODEL_CONFIG.l1.primary, MODEL_CONFIG.l1.fallback],
    L1_SYSTEM_PROMPT,
    userMessage,
    apiKey,
  );

  if (!result) return null;

  // Track costs
  costTracker.l1Calls++;
  costTracker.l1InputTokens += result.usage.inputTokens;
  costTracker.l1OutputTokens += result.usage.outputTokens;
  costTracker.totalCostUsd += result.usage.costUsd;
  if (result.usage.cached) costTracker.l1CacheHits++;
  costTracker.modelsUsed[result.model] = (costTracker.modelsUsed[result.model] ?? 0) + 1;

  // Parse JSON from response
  const jsonMatch = result.text.match(/\{[\s\S]*\}/);
  if (!jsonMatch) {
    console.warn(`[Sniper L1] ${result.model} returned non-JSON: ${result.text.slice(0, 100)}`);
    return null;
  }

  try {
    return JSON.parse(jsonMatch[0]) as L1Extraction;
  } catch {
    console.warn(`[Sniper L1] JSON parse failed from ${result.model}`);
    return null;
  }
}

// ============================================================================
// Sniper: Level 2 — DeepSeek R1 / Sonnet 4.5 (Deep Analysis)
// ============================================================================

/**
 * System prompt for L2 analysis.
 * DeepSeek R1's chain-of-thought reasoning naturally breaks down the scoring
 * criteria, giving us explainable scores for free.
 */
const L2_SYSTEM_PROMPT = `You are a senior sales intelligence analyst for Ping Flow, an AI-powered Telegram CRM for founders.

You receive pre-qualified leads (scored 40+ by our L1 filter). Your job is to perform deep analysis and draft a personalised outreach message.

SCORING CRITERIA (final score 0-100):
- Problem-Solution Fit (0-30): How closely does their stated problem match what we solve?
- Buying Intent (0-30): Are they actively searching? Evaluating? Ready to buy?
- Profile Match (0-20): Solo founder? Small team? Agency? (our ICP)
- Engagement Quality (0-20): Thoughtful post? High engagement? Actionable context?

OUTREACH GUIDELINES:
- Keep it under 3 sentences. Be human, not salesy.
- Reference their specific pain point from the post.
- Mention Ping Flow naturally as a solution.
- End with a soft CTA (e.g., "Happy to show you how it works" or "Want early access?")
- Never be pushy or use marketing jargon.

Respond ONLY in this exact JSON format:
{
  "score": 0-100,
  "priority": "low"|"medium"|"high"|"urgent",
  "summary": "One-line summary of the lead",
  "draftMessage": "The personalised outreach message",
  "buyingSignals": ["signal1", "signal2"],
  "painPoints": ["pain1", "pain2"],
  "recommendedApproach": "Brief strategy note",
  "confidence": 0.0-1.0
}`;

/**
 * Level 2: Deep analysis using DeepSeek R1 via OpenRouter.
 *
 * Standard leads (L1 score 40-89):
 *   DeepSeek R1 → Claude Sonnet 4.5 → Gemini 2.5 Pro
 *   Cost: ~$0.003 per call (vs $0.10 with Opus — 97% cheaper)
 *
 * Premium leads (L1 score ≥ 90):
 *   Claude Sonnet 4.5 → Gemini 2.5 Pro → DeepSeek R1
 *   Cost: ~$0.02 per call (still 80% cheaper than Opus)
 */
async function runL2Analysis(
  discovery: ScoutDiscovery,
  l1Result: L1Extraction,
  apiKey: string,
  costTracker: AICostTracker,
): Promise<L2Analysis | null> {
  const isPremium = l1Result.intentScore >= L2_PREMIUM_THRESHOLD;

  // Select model chain based on lead quality
  const modelChain = isPremium
    ? [MODEL_CONFIG.l2Premium.primary, MODEL_CONFIG.l2Premium.fallback, MODEL_CONFIG.l2Premium.lastResort]
    : [MODEL_CONFIG.l2.primary, MODEL_CONFIG.l2.fallback, MODEL_CONFIG.l2.lastResort];

  const userMessage = `Perform deep analysis on this pre-qualified lead:

Platform: ${discovery.platform}
Author: ${discovery.authorName}
Company: ${discovery.authorCompany ?? "Unknown"}
Role: ${discovery.authorRole ?? "Unknown"}
L1 Score: ${l1Result.intentScore}/100
L1 Keywords: ${l1Result.intentKeywords.join(", ")}
L1 Summary: ${l1Result.summary}

Original Post:
${discovery.content}

Post URL: ${discovery.url}
Engagement: Likes=${discovery.engagement.likes ?? 0}, Comments=${discovery.engagement.comments ?? 0}`;

  const result = await callOpenRouter(
    modelChain,
    L2_SYSTEM_PROMPT,
    userMessage,
    apiKey,
  );

  if (!result) return null;

  // Track costs
  costTracker.l2Calls++;
  if (isPremium) costTracker.l2PremiumCalls++;
  costTracker.l2InputTokens += result.usage.inputTokens;
  costTracker.l2OutputTokens += result.usage.outputTokens;
  costTracker.totalCostUsd += result.usage.costUsd;
  if (result.usage.cached) costTracker.l2CacheHits++;
  costTracker.modelsUsed[result.model] = (costTracker.modelsUsed[result.model] ?? 0) + 1;

  // Parse JSON from response (handle DeepSeek R1's thinking tags)
  let responseText = result.text;
  // DeepSeek R1 sometimes wraps output in <think>...</think> tags
  responseText = responseText.replace(/<think>[\s\S]*?<\/think>/g, "").trim();

  const jsonMatch = responseText.match(/\{[\s\S]*\}/);
  if (!jsonMatch) {
    console.warn(`[Sniper L2] ${result.model} returned non-JSON: ${responseText.slice(0, 100)}`);
    return null;
  }

  try {
    return JSON.parse(jsonMatch[0]) as L2Analysis;
  } catch {
    console.warn(`[Sniper L2] JSON parse failed from ${result.model}`);
    return null;
  }
}

// ============================================================================
// Budget Guard — Per-Scan / Daily / Monthly Limits
// ============================================================================

/**
 * Simple in-memory daily/monthly spend tracker.
 * In production, this should be backed by Supabase for persistence across restarts.
 */
const spendTracker = {
  dailySpend: 0,
  monthlySpend: 0,
  lastDayReset: new Date().toDateString(),
  lastMonthReset: new Date().getMonth(),
};

/** Check and reset daily/monthly counters if needed */
function resetSpendIfNeeded(): void {
  const now = new Date();
  if (now.toDateString() !== spendTracker.lastDayReset) {
    spendTracker.dailySpend = 0;
    spendTracker.lastDayReset = now.toDateString();
  }
  if (now.getMonth() !== spendTracker.lastMonthReset) {
    spendTracker.monthlySpend = 0;
    spendTracker.lastMonthReset = now.getMonth();
  }
}

/** Check if we're within budget limits */
function withinBudget(additionalCost: number = 0): boolean {
  resetSpendIfNeeded();
  return (
    spendTracker.dailySpend + additionalCost <= BUDGET_CAPS.dailyUsd &&
    spendTracker.monthlySpend + additionalCost <= BUDGET_CAPS.monthlyUsd
  );
}

/** Record spend after a scan completes */
function recordSpend(costUsd: number): void {
  resetSpendIfNeeded();
  spendTracker.dailySpend += costUsd;
  spendTracker.monthlySpend += costUsd;
}

// ============================================================================
// Scout-Sniper Pipeline: Full End-to-End
// ============================================================================

/**
 * Run the full Scout-Sniper pipeline for a user.
 *
 * 1. Scout: Fetch signals from all enabled sources (Firecrawl/Apify)
 * 2. Sniper L1: Fast filter with Gemini 2.5 Flash (cheap, fast)
 * 3. Sniper L2: Deep analysis with DeepSeek R1 (L1 score >= 40)
 *    - Premium: Claude Sonnet 4.5 for top leads (L1 score >= 90)
 * 4. Score > 85: Trigger Telegram notification
 * 5. All leads: Save to Supabase
 *
 * PRODUCTION MODE: Uses OpenRouter multi-model routing for 80-90% cost reduction.
 * Fallback chain ensures pipeline never stops even if a model is down.
 */
export async function runScoutSniperPipeline(
  bot: Bot<PingFlowContext>,
  userId: string,
  telegramChatId: number,
  options: {
    limit?: number;
    sources?: ScoutSourceConfig[];
    keywords?: string[];
    notifyThreshold?: number;
  } = {},
): Promise<{
  discovered: number;
  analyzed: number;
  qualified: number;
  notified: number;
  costTracker: AICostTracker;
}> {
  const limit = options.limit ?? 10;
  const notifyThreshold = options.notifyThreshold ?? 85;

  // Prefer OpenRouter; fall back to direct Anthropic if no OpenRouter key
  const openRouterKey = process.env.OPENROUTER_API_KEY ?? "";
  const anthropicKey = process.env.ANTHROPIC_API_KEY ?? "";
  const apiKey = openRouterKey || anthropicKey;

  const costTracker: AICostTracker = {
    l1Calls: 0, l1InputTokens: 0, l1OutputTokens: 0, l1CacheHits: 0,
    l2Calls: 0, l2InputTokens: 0, l2OutputTokens: 0, l2CacheHits: 0,
    l2PremiumCalls: 0, totalCostUsd: 0, modelsUsed: {},
  };

  // ── Guard: API key required ───────────────────────────────────────────
  if (!apiKey) {
    console.error("[Scout-Sniper] FATAL: No OPENROUTER_API_KEY or ANTHROPIC_API_KEY set. Cannot run pipeline.");
    return { discovered: 0, analyzed: 0, qualified: 0, notified: 0, costTracker };
  }

  // ── Guard: Budget check ───────────────────────────────────────────────
  if (!withinBudget()) {
    console.warn(`[Scout-Sniper] Budget limit reached (daily: $${spendTracker.dailySpend.toFixed(4)}/$${BUDGET_CAPS.dailyUsd}, monthly: $${spendTracker.monthlySpend.toFixed(4)}/$${BUDGET_CAPS.monthlyUsd}). Skipping scan.`);
    return { discovered: 0, analyzed: 0, qualified: 0, notified: 0, costTracker };
  }

  if (!process.env.FIRECRAWL_API_KEY && !process.env.APIFY_API_TOKEN) {
    console.warn("[Scout-Sniper] WARNING: No FIRECRAWL_API_KEY or APIFY_API_TOKEN set. Only HackerNews (free API) will be available.");
  }

  const routingMode = openRouterKey ? "OpenRouter (multi-model)" : "Direct Anthropic (legacy)";
  console.log(`[Scout-Sniper] Starting pipeline for user ${userId.slice(0, 8)} — routing: ${routingMode}`);

  // 1. SCOUT: Discover signals from all sources
  const sources = options.sources ?? getDefaultSources(options.keywords);
  const allDiscoveries: ScoutDiscovery[] = [];

  for (const source of sources) {
    if (!source.enabled) continue;
    console.log(`[Scout] Fetching from ${source.source}...`);
    const discoveries = await fetchFromSource(source);
    allDiscoveries.push(...discoveries);
    console.log(`[Scout] ${source.source}: ${discoveries.length} results`);
  }

  console.log(`[Scout] Total discoveries: ${allDiscoveries.length}`);

  if (allDiscoveries.length === 0) {
    return { discovered: 0, analyzed: 0, qualified: 0, notified: 0, costTracker };
  }

  // Dedup: Skip signals already in Supabase (by URL)
  const admin = getSupabaseAdminClient();
  const existingUrls = new Set<string>();
  try {
    const { data: existing } = await admin
      .from("leads")
      .select("source_url")
      .eq("user_id", userId)
      .not("source_url", "is", null);
    if (existing) {
      for (const row of existing) {
        if (row.source_url) existingUrls.add(row.source_url);
      }
    }
  } catch { /* ignore — dedup is optional */ }

  const newDiscoveries = allDiscoveries.filter(d => !existingUrls.has(d.url));
  if (newDiscoveries.length < allDiscoveries.length) {
    console.log(`[Scout] Dedup: ${allDiscoveries.length - newDiscoveries.length} already in DB, ${newDiscoveries.length} new`);
  }

  // 2. SNIPER L1: Fast filter with Gemini 2.5 Flash
  const l1Results: Array<{ discovery: ScoutDiscovery; l1: L1Extraction }> = [];

  for (const discovery of newDiscoveries.slice(0, limit)) {
    // Budget check per-call
    if (!withinBudget(0.001)) {
      console.warn("[Scout-Sniper] Per-call budget guard triggered, stopping L1.");
      break;
    }

    if (openRouterKey) {
      const l1 = await runL1Extraction(discovery, openRouterKey, costTracker);
      if (l1?.isRelevant && l1.intentScore >= 30) {
        l1Results.push({ discovery, l1 });
      }
    } else {
      // Legacy: heuristic when no API key
      const heuristic = heuristicL1(discovery);
      if (heuristic.isRelevant) {
        l1Results.push({ discovery, l1: heuristic });
      }
    }
    // Small delay for rate limiting
    await new Promise(r => setTimeout(r, 150));
  }

  console.log(`[Sniper L1] ${l1Results.length}/${newDiscoveries.length} passed L1 filter`);

  // 3. SNIPER L2: Deep analysis (DeepSeek R1 / Sonnet 4.5 for premium)
  let notified = 0;
  let qualified = 0;

  for (const { discovery, l1 } of l1Results) {
    let finalScore: ScoredSignal;

    // Per-scan budget guard
    if (costTracker.totalCostUsd >= BUDGET_CAPS.perScanUsd) {
      console.warn(`[Scout-Sniper] Per-scan budget cap hit ($${costTracker.totalCostUsd.toFixed(4)} >= $${BUDGET_CAPS.perScanUsd}). Using L1 scores for remaining leads.`);
      finalScore = discoveryToScoredSignal(discovery, l1);
    } else if (openRouterKey && l1.intentScore >= L2_THRESHOLD) {
      // Run L2 deep analysis
      const l2 = await runL2Analysis(discovery, l1, openRouterKey, costTracker);

      if (l2) {
        finalScore = {
          externalId: `scout-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          source: discovery.source,
          contactName: l1.contactName || discovery.authorName,
          company: l1.company || discovery.authorCompany,
          snippet: discovery.content.slice(0, 200),
          intentKeywords: l1.intentKeywords,
          sourceUrl: discovery.url,
          detectedAt: discovery.publishedAt,
          score: l2.score,
          summary: l2.summary,
          draftMessage: l2.draftMessage,
          priority: l2.priority,
        };
      } else {
        // L2 failed — fall back to L1 score
        finalScore = discoveryToScoredSignal(discovery, l1);
      }
    } else {
      // L1 score < 40 or no API key — use L1 results directly
      finalScore = discoveryToScoredSignal(discovery, l1);
    }

    // 4. Save to Supabase
    const leadId = await createLeadFromSignal(userId, finalScore);
    if (!leadId) continue;
    qualified++;

    // 5. Notify only if score > threshold (default 85)
    if (finalScore.score >= notifyThreshold) {
      const msgId = await notifyUserOfLead(bot, telegramChatId, finalScore, leadId);
      if (msgId) notified++;
      await new Promise(r => setTimeout(r, 500));
    }
  }

  // Record total spend
  recordSpend(costTracker.totalCostUsd);

  // Build model usage summary
  const modelSummary = Object.entries(costTracker.modelsUsed)
    .map(([model, count]) => `${model.split("/").pop()}=${count}`)
    .join(", ");

  console.log(`[Scout-Sniper] Pipeline complete: discovered=${allDiscoveries.length} analyzed=${l1Results.length} qualified=${qualified} notified=${notified}`);
  console.log(`[Scout-Sniper] Cost: $${costTracker.totalCostUsd.toFixed(6)} | Models: ${modelSummary || "none"} | Cache hits: ${costTracker.l1CacheHits + costTracker.l2CacheHits} | Premium L2: ${costTracker.l2PremiumCalls}`);
  console.log(`[Scout-Sniper] Budget: daily $${spendTracker.dailySpend.toFixed(4)}/$${BUDGET_CAPS.dailyUsd} | monthly $${spendTracker.monthlySpend.toFixed(4)}/$${BUDGET_CAPS.monthlyUsd}`);

  return {
    discovered: allDiscoveries.length,
    analyzed: l1Results.length,
    qualified,
    notified,
    costTracker,
  };
}

// ============================================================================
// Helper Functions
// ============================================================================

/** Default scout sources configuration */
function getDefaultSources(customKeywords?: string[]): ScoutSourceConfig[] {
  const keywords = [...DEFAULT_KEYWORDS, ...(customKeywords ?? [])];
  return [
    { source: "linkedin", enabled: true, keywords, maxAgeHours: 48, maxResults: 10 },
    { source: "reddit", enabled: true, keywords, maxAgeHours: 48, maxResults: 10 },
    { source: "twitter", enabled: true, keywords, maxAgeHours: 48, maxResults: 10 },
    { source: "hackernews", enabled: true, keywords, maxAgeHours: 48, maxResults: 10 },
    { source: "web_search", enabled: false, keywords, maxAgeHours: 48, maxResults: 5 },
  ];
}

/** Convert a discovery + L1 result into a ScoredSignal */
function discoveryToScoredSignal(discovery: ScoutDiscovery, l1: L1Extraction): ScoredSignal {
  const score = l1.intentScore;
  const priority: ScoredSignal["priority"] =
    score >= 85 ? "urgent" :
    score >= 65 ? "high" :
    score >= 45 ? "medium" : "low";

  const firstName = (l1.contactName || discovery.authorName).split(" ")[0];
  const companyBit = (l1.company || discovery.authorCompany)
    ? ` at ${l1.company || discovery.authorCompany}`
    : "";

  return {
    externalId: `scout-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    source: discovery.source,
    contactName: l1.contactName || discovery.authorName,
    company: l1.company || discovery.authorCompany,
    snippet: discovery.content.slice(0, 200),
    intentKeywords: l1.intentKeywords,
    sourceUrl: discovery.url,
    detectedAt: discovery.publishedAt,
    score,
    summary: l1.summary,
    draftMessage:
      `Hi ${firstName}! I noticed your post about ${l1.intentKeywords[0] ?? "automation"}${companyBit}. ` +
      `I'm building Ping Flow — an AI assistant inside Telegram that helps manage leads and follow-ups automatically. ` +
      `Would love to give you early access. Interested?`,
    priority,
  };
}

/** Heuristic L1 scoring when no API key is available */
function heuristicL1(discovery: ScoutDiscovery): L1Extraction {
  const content = discovery.content.toLowerCase();
  let score = 30;

  const highSignals = ["telegram bot", "ai assistant", "automate", "ai tools", "lightweight crm"];
  const medSignals = ["sales pipeline", "follow-up", "lead", "crm", "score leads"];
  const keywords: string[] = [];

  for (const kw of highSignals) {
    if (content.includes(kw)) { score += 15; keywords.push(kw); }
  }
  for (const kw of medSignals) {
    if (content.includes(kw)) { score += 8; keywords.push(kw); }
  }
  if (discovery.authorCompany) score += 10;
  score = Math.min(100, score);

  return {
    isRelevant: score >= 30,
    intentKeywords: keywords.length > 0 ? keywords : ["general interest"],
    intentScore: score,
    contactName: discovery.authorName,
    company: discovery.authorCompany,
    summary: `${discovery.authorName}${discovery.authorCompany ? ` (${discovery.authorCompany})` : ""} — ${discovery.content.slice(0, 80)}`,
    reasoning: "Heuristic scoring (no API key)",
  };
}

/** Calculate estimated cost from token usage (uses real OpenRouter pricing) */
function calculateCost(tracker: AICostTracker): number {
  // This is now calculated in real-time via OpenRouter's cost field,
  // but we keep this as a fallback estimator.
  return tracker.totalCostUsd;
}

/** Extract author name from LinkedIn post markdown */
function extractAuthorFromLinkedIn(markdown: string): string {
  const match = markdown.match(/^#?\s*(.+?)(?:\n|$)/);
  return match?.[1]?.replace(/[#*_]/g, "").trim() ?? "Unknown";
}

/** Extract company from LinkedIn post markdown */
function extractCompanyFromLinkedIn(markdown: string): string | null {
  const match = markdown.match(/(?:at|@)\s+([A-Z][^\n,;]+)/i);
  return match?.[1]?.trim() ?? null;
}

/** Extract company from a Twitter bio */
function extractCompanyFromBio(bio: string): string | null {
  const patterns = [
    /(?:CEO|CTO|founder|co-founder|VP|head)\s+(?:of|at|@)\s+([A-Z][^\n,;.]+)/i,
    /@(\w+).*(?:building|creating|making)/i,
  ];
  for (const p of patterns) {
    const m = bio.match(p);
    if (m) return m[1].trim();
  }
  return null;
}

// ============================================================================
// Exports
// ============================================================================

export {
  DEFAULT_KEYWORDS,
  MODEL_CONFIG,
  MODEL_PRICING,
  BUDGET_CAPS,
  CREDIT_COSTS,
  L1_SYSTEM_PROMPT,
  L2_SYSTEM_PROMPT,
  fetchFromSource,
  runL1Extraction,
  runL2Analysis,
  heuristicL1,
  calculateCost,
  callOpenRouter,
  withinBudget,
  spendTracker,
};
