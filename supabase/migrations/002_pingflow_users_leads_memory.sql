-- ============================================================================
-- Ping Flow Migration 002: Users, Leads & Memory
-- ============================================================================
--
-- Purpose: Add the three business-critical table groups for Ping Flow:
--   1. USERS  – extends profiles with Telegram-first fields + subscription tiers
--   2. LEADS  – CRM-lite pipeline captured from conversations
--   3. MEMORY – long-term per-user knowledge base for personalised AI
--
-- Prerequisites: 001_initial_schema.sql (profiles, sessions, messages, etc.)
-- Scaling target: 10,000+ users, millions of memory entries
--
-- Run in Supabase SQL Editor or via `supabase db push`.
-- ============================================================================


-- ============================================================================
-- 1.  USERS  (extends profiles with Ping Flow-specific data)
-- ============================================================================
-- profiles already stores auth-level identity.  This table holds the
-- *product* layer: subscription tier, onboarding state, referral tracking,
-- Telegram-specific metadata, and business-relevant flags.

CREATE TABLE IF NOT EXISTS public.users (
    id              UUID PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,

    -- Telegram identity (primary channel for Ping Flow)
    telegram_user_id    BIGINT UNIQUE,              -- Telegram numeric user id
    telegram_username   TEXT,                        -- @handle (nullable; not all users set one)
    telegram_first_name TEXT,
    telegram_last_name  TEXT,
    telegram_photo_url  TEXT,
    telegram_language   TEXT DEFAULT 'en',           -- BCP-47 language code from Telegram

    -- Product state
    subscription_tier   TEXT NOT NULL DEFAULT 'free'
        CHECK (subscription_tier IN ('free', 'pro', 'team', 'enterprise')),
    onboarding_step     TEXT DEFAULT 'welcome',      -- wizard progress (welcome → channel_linked → ready)
    is_bot_blocked      BOOLEAN DEFAULT FALSE,       -- user pressed "Stop Bot" in Telegram

    -- Referral / growth
    referred_by         UUID REFERENCES public.users(id) ON DELETE SET NULL,
    referral_code       TEXT UNIQUE,                 -- auto-generated shareable code
    referral_count      INTEGER DEFAULT 0,

    -- Business metadata
    company_name        TEXT,
    job_title           TEXT,
    industry            TEXT,
    timezone            TEXT DEFAULT 'UTC',
    locale              TEXT DEFAULT 'en',

    -- Aggregate stats (denormalised for fast dashboard reads)
    total_messages      INTEGER DEFAULT 0,
    total_tokens_used   BIGINT  DEFAULT 0,
    total_cost_usd      DECIMAL(12,4) DEFAULT 0,
    last_active_at      TIMESTAMPTZ,

    -- Timestamps
    created_at          TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at          TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

-- Indexes
CREATE INDEX IF NOT EXISTS idx_users_telegram_user_id
    ON public.users(telegram_user_id);
CREATE INDEX IF NOT EXISTS idx_users_subscription_tier
    ON public.users(subscription_tier);
CREATE INDEX IF NOT EXISTS idx_users_referral_code
    ON public.users(referral_code) WHERE referral_code IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_users_last_active
    ON public.users(last_active_at DESC NULLS LAST);
CREATE INDEX IF NOT EXISTS idx_users_created_at
    ON public.users(created_at DESC);

-- RLS
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can read own user record" ON public.users
    FOR SELECT USING (auth.uid() = id);
CREATE POLICY "Users can update own user record" ON public.users
    FOR UPDATE USING (auth.uid() = id);
CREATE POLICY "Service role can insert users" ON public.users
    FOR INSERT WITH CHECK (true);

-- Auto-update updated_at
CREATE TRIGGER update_users_updated_at
    BEFORE UPDATE ON public.users
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();


-- ============================================================================
-- 2.  LEADS  (CRM-lite pipeline captured from conversations)
-- ============================================================================
-- Every time the AI detects a "lead signal" (interest, question about pricing,
-- feature request, intent to buy), it creates or updates a lead row.
-- The user sees their pipeline in a dashboard; the bot can follow up via cron.

CREATE TYPE public.lead_status AS ENUM (
    'new',              -- just captured
    'contacted',        -- bot or user sent follow-up
    'qualified',        -- AI scored high intent
    'proposal_sent',    -- pricing / demo link shared
    'won',              -- converted
    'lost',             -- closed-lost / unresponsive
    'archived'          -- manually archived
);

CREATE TYPE public.lead_source AS ENUM (
    'telegram_dm',      -- direct message to the bot
    'telegram_group',   -- group chat mention
    'whatsapp',
    'discord',
    'web_chat',
    'api',              -- programmatic via API
    'manual'            -- manually entered
);

CREATE TABLE IF NOT EXISTS public.leads (
    id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id         UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,

    -- Lead identity
    contact_name        TEXT NOT NULL,
    contact_email       TEXT,
    contact_phone       TEXT,
    contact_company     TEXT,
    contact_channel     TEXT,                        -- source channel id
    contact_channel_uid TEXT,                        -- channel-specific user id of the lead

    -- Pipeline
    status          public.lead_status NOT NULL DEFAULT 'new',
    source          public.lead_source NOT NULL DEFAULT 'telegram_dm',
    score           SMALLINT DEFAULT 0               -- 0-100 AI confidence score
        CHECK (score >= 0 AND score <= 100),
    priority        TEXT DEFAULT 'medium'
        CHECK (priority IN ('low', 'medium', 'high', 'urgent')),

    -- Context
    summary         TEXT,                            -- AI-generated one-liner
    notes           TEXT,                            -- user/AI can append notes
    tags            TEXT[] DEFAULT '{}',              -- freeform tags
    intent_signals  JSONB DEFAULT '[]',              -- [{signal, confidence, detectedAt}]

    -- Linked conversation
    session_id      UUID REFERENCES public.sessions(id) ON DELETE SET NULL,
    first_message_id UUID REFERENCES public.messages(id) ON DELETE SET NULL,

    -- Follow-up
    next_followup_at TIMESTAMPTZ,                    -- when the bot should nudge
    last_contacted_at TIMESTAMPTZ,

    -- Value
    estimated_value_usd DECIMAL(12,2),               -- deal size estimate

    -- Metadata
    metadata        JSONB DEFAULT '{}',

    -- Timestamps
    created_at      TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at      TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    closed_at       TIMESTAMPTZ                      -- when status moved to won/lost/archived
);

-- Indexes
CREATE INDEX IF NOT EXISTS idx_leads_user_id
    ON public.leads(user_id);
CREATE INDEX IF NOT EXISTS idx_leads_status
    ON public.leads(user_id, status);
CREATE INDEX IF NOT EXISTS idx_leads_source
    ON public.leads(source);
CREATE INDEX IF NOT EXISTS idx_leads_next_followup
    ON public.leads(next_followup_at ASC NULLS LAST)
    WHERE status NOT IN ('won', 'lost', 'archived');
CREATE INDEX IF NOT EXISTS idx_leads_created_at
    ON public.leads(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_leads_score
    ON public.leads(user_id, score DESC)
    WHERE status NOT IN ('won', 'lost', 'archived');
-- GIN index for tag-based filtering
CREATE INDEX IF NOT EXISTS idx_leads_tags
    ON public.leads USING gin(tags);

-- RLS
ALTER TABLE public.leads ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can read own leads" ON public.leads
    FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users can manage own leads" ON public.leads
    FOR ALL USING (auth.uid() = user_id);

-- Auto-update updated_at
CREATE TRIGGER update_leads_updated_at
    BEFORE UPDATE ON public.leads
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();


-- ============================================================================
-- 3.  MEMORY  (long-term per-user knowledge base)
-- ============================================================================
-- The AI stores important facts, preferences, and context about each user so
-- it can be genuinely helpful across conversations.  Memory entries are
-- semantic-searchable via pgvector embeddings.

CREATE TYPE public.memory_type AS ENUM (
    'fact',             -- "User works at Acme Corp"
    'preference',       -- "User prefers concise answers"
    'instruction',      -- "Always greet user by first name"
    'summary',          -- Conversation summary (auto-generated)
    'context',          -- Business/domain context
    'relationship',     -- "User introduced Lead X"
    'feedback'          -- "User said the last report was too long"
);

CREATE TYPE public.memory_source AS ENUM (
    'ai_extracted',     -- AI automatically pulled from conversation
    'user_explicit',    -- User said "/remember ..."
    'system',           -- System-generated (e.g., onboarding facts)
    'api'               -- Ingested via API
);

CREATE TABLE IF NOT EXISTS public.memory (
    id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id         UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,

    -- Content
    content         TEXT NOT NULL,                    -- the actual memory text
    memory_type     public.memory_type NOT NULL DEFAULT 'fact',
    source          public.memory_source NOT NULL DEFAULT 'ai_extracted',

    -- Categorisation
    category        TEXT,                            -- e.g. "work", "personal", "project-x"
    tags            TEXT[] DEFAULT '{}',
    importance      SMALLINT DEFAULT 5               -- 1-10 (10 = most important)
        CHECK (importance >= 1 AND importance <= 10),

    -- Provenance
    session_id      UUID REFERENCES public.sessions(id) ON DELETE SET NULL,
    message_id      UUID REFERENCES public.messages(id) ON DELETE SET NULL,
    extracted_from  TEXT,                             -- snippet of the source message

    -- Vector embedding for semantic retrieval (same dim as messages table)
    embedding       vector(1536),

    -- Lifecycle
    is_active       BOOLEAN DEFAULT TRUE,            -- soft-delete; hide from context
    expires_at      TIMESTAMPTZ,                     -- optional TTL (NULL = permanent)
    access_count    INTEGER DEFAULT 0,               -- how many times retrieved for context
    last_accessed_at TIMESTAMPTZ,

    -- Timestamps
    created_at      TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at      TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

-- Indexes
CREATE INDEX IF NOT EXISTS idx_memory_user_id
    ON public.memory(user_id);
CREATE INDEX IF NOT EXISTS idx_memory_user_active
    ON public.memory(user_id, is_active)
    WHERE is_active = TRUE;
CREATE INDEX IF NOT EXISTS idx_memory_type
    ON public.memory(user_id, memory_type)
    WHERE is_active = TRUE;
CREATE INDEX IF NOT EXISTS idx_memory_importance
    ON public.memory(user_id, importance DESC)
    WHERE is_active = TRUE;
CREATE INDEX IF NOT EXISTS idx_memory_created_at
    ON public.memory(created_at DESC);
-- GIN index for tag-based filtering
CREATE INDEX IF NOT EXISTS idx_memory_tags
    ON public.memory USING gin(tags);
-- HNSW vector index for fast semantic search
CREATE INDEX IF NOT EXISTS idx_memory_embedding
    ON public.memory USING hnsw (embedding vector_cosine_ops)
    WITH (m = 16, ef_construction = 64);

-- RLS
ALTER TABLE public.memory ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can read own memories" ON public.memory
    FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users can manage own memories" ON public.memory
    FOR ALL USING (auth.uid() = user_id);

-- Auto-update updated_at
CREATE TRIGGER update_memory_updated_at
    BEFORE UPDATE ON public.memory
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();


-- ============================================================================
-- Functions
-- ============================================================================

-- Function: Semantic search across user memories
CREATE OR REPLACE FUNCTION public.search_memory(
    p_query_embedding   vector(1536),
    p_user_id           UUID,
    p_match_count       INT DEFAULT 10,
    p_min_importance    SMALLINT DEFAULT 1,
    p_memory_types      public.memory_type[] DEFAULT NULL
)
RETURNS TABLE (
    id              UUID,
    content         TEXT,
    memory_type     public.memory_type,
    category        TEXT,
    importance      SMALLINT,
    similarity      FLOAT,
    created_at      TIMESTAMPTZ
)
LANGUAGE plpgsql STABLE
AS $$
BEGIN
    RETURN QUERY
    SELECT
        m.id,
        m.content,
        m.memory_type,
        m.category,
        m.importance,
        1 - (m.embedding <=> p_query_embedding) AS similarity,
        m.created_at
    FROM public.memory m
    WHERE
        m.user_id = p_user_id
        AND m.is_active = TRUE
        AND (m.expires_at IS NULL OR m.expires_at > NOW())
        AND m.embedding IS NOT NULL
        AND m.importance >= p_min_importance
        AND (p_memory_types IS NULL OR m.memory_type = ANY(p_memory_types))
    ORDER BY m.embedding <=> p_query_embedding
    LIMIT p_match_count;
END;
$$;

-- Function: Auto-create user record when a profile is created
-- (runs after the handle_new_user trigger creates a profile)
CREATE OR REPLACE FUNCTION public.handle_new_pingflow_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public
AS $$
BEGIN
    INSERT INTO public.users (id, timezone)
    VALUES (NEW.id, COALESCE(NEW.timezone, 'UTC'))
    ON CONFLICT (id) DO NOTHING;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_profile_created_pingflow ON public.profiles;
CREATE TRIGGER on_profile_created_pingflow
    AFTER INSERT ON public.profiles
    FOR EACH ROW EXECUTE FUNCTION public.handle_new_pingflow_user();

-- Function: Upsert a lead (idempotent by contact_channel + contact_channel_uid)
CREATE OR REPLACE FUNCTION public.upsert_lead(
    p_user_id           UUID,
    p_contact_name      TEXT,
    p_contact_channel   TEXT,
    p_contact_channel_uid TEXT,
    p_source            public.lead_source DEFAULT 'telegram_dm',
    p_summary           TEXT DEFAULT NULL,
    p_score             SMALLINT DEFAULT 50,
    p_session_id        UUID DEFAULT NULL,
    p_message_id        UUID DEFAULT NULL,
    p_intent_signal     JSONB DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
AS $$
DECLARE
    v_lead_id UUID;
BEGIN
    -- Try to find existing lead for this contact on this channel
    SELECT id INTO v_lead_id
    FROM public.leads
    WHERE user_id = p_user_id
      AND contact_channel = p_contact_channel
      AND contact_channel_uid = p_contact_channel_uid
      AND status NOT IN ('won', 'lost', 'archived')
    LIMIT 1;

    IF v_lead_id IS NOT NULL THEN
        -- Update existing lead
        UPDATE public.leads SET
            score = GREATEST(score, p_score),
            summary = COALESCE(p_summary, summary),
            session_id = COALESCE(p_session_id, session_id),
            intent_signals = CASE
                WHEN p_intent_signal IS NOT NULL
                THEN intent_signals || jsonb_build_array(p_intent_signal)
                ELSE intent_signals
            END,
            updated_at = NOW()
        WHERE id = v_lead_id;
    ELSE
        -- Create new lead
        INSERT INTO public.leads (
            user_id, contact_name, contact_channel, contact_channel_uid,
            source, summary, score, session_id, first_message_id,
            intent_signals
        ) VALUES (
            p_user_id, p_contact_name, p_contact_channel, p_contact_channel_uid,
            p_source, p_summary, p_score, p_session_id, p_message_id,
            CASE
                WHEN p_intent_signal IS NOT NULL
                THEN jsonb_build_array(p_intent_signal)
                ELSE '[]'::jsonb
            END
        )
        RETURNING id INTO v_lead_id;
    END IF;

    RETURN v_lead_id;
END;
$$;

-- Function: Increment user aggregate stats (called after each AI response)
CREATE OR REPLACE FUNCTION public.increment_user_stats(
    p_user_id       UUID,
    p_messages      INTEGER DEFAULT 1,
    p_tokens        BIGINT  DEFAULT 0,
    p_cost_usd      DECIMAL DEFAULT 0
)
RETURNS VOID
LANGUAGE plpgsql
AS $$
BEGIN
    UPDATE public.users SET
        total_messages    = total_messages    + p_messages,
        total_tokens_used = total_tokens_used + p_tokens,
        total_cost_usd    = total_cost_usd   + p_cost_usd,
        last_active_at    = NOW()
    WHERE id = p_user_id;
END;
$$;

-- Function: Generate a referral code
CREATE OR REPLACE FUNCTION public.generate_referral_code()
RETURNS TEXT
LANGUAGE plpgsql
AS $$
DECLARE
    v_code TEXT;
    v_exists BOOLEAN;
BEGIN
    LOOP
        -- 8-char alphanumeric code
        v_code := upper(substr(md5(random()::text || clock_timestamp()::text), 1, 8));
        SELECT EXISTS(SELECT 1 FROM public.users WHERE referral_code = v_code) INTO v_exists;
        EXIT WHEN NOT v_exists;
    END LOOP;
    RETURN v_code;
END;
$$;


-- ============================================================================
-- Grants
-- ============================================================================

GRANT ALL ON public.users TO authenticated;
GRANT ALL ON public.leads TO authenticated;
GRANT ALL ON public.memory TO authenticated;
GRANT EXECUTE ON FUNCTION public.search_memory TO authenticated;
GRANT EXECUTE ON FUNCTION public.upsert_lead TO authenticated;
GRANT EXECUTE ON FUNCTION public.increment_user_stats TO authenticated;
GRANT EXECUTE ON FUNCTION public.generate_referral_code TO authenticated;


-- ============================================================================
-- Comments
-- ============================================================================

COMMENT ON TABLE  public.users  IS 'Ping Flow user profiles – extends auth profiles with product/subscription/Telegram data';
COMMENT ON TABLE  public.leads  IS 'CRM-lite lead pipeline captured from AI conversations';
COMMENT ON TABLE  public.memory IS 'Long-term per-user knowledge base with vector embeddings for personalised AI';

COMMENT ON FUNCTION public.search_memory  IS 'Semantic similarity search across a user''s memories';
COMMENT ON FUNCTION public.upsert_lead    IS 'Idempotent lead upsert by channel + channel_uid';
COMMENT ON FUNCTION public.increment_user_stats IS 'Atomically increment aggregate user stats';
COMMENT ON FUNCTION public.generate_referral_code IS 'Generate a unique 8-char referral code';

COMMENT ON TYPE public.lead_status  IS 'Lead pipeline stages';
COMMENT ON TYPE public.lead_source  IS 'Channel where the lead was captured';
COMMENT ON TYPE public.memory_type  IS 'Category of a memory entry';
COMMENT ON TYPE public.memory_source IS 'How the memory was captured';


-- ============================================================================
-- Scaling Notes
-- ============================================================================
--
-- MEMORY TABLE PARTITIONING:
--   At ~5M+ rows, partition by user_id hash (e.g. 16 partitions):
--     ALTER TABLE public.memory RENAME TO memory_old;
--     CREATE TABLE public.memory (LIKE memory_old INCLUDING ALL) PARTITION BY HASH (user_id);
--     CREATE TABLE memory_p0  PARTITION OF memory FOR VALUES WITH (MODULUS 16, REMAINDER 0);
--     ...
--
-- LEADS TABLE:
--   Unlikely to need partitioning (10K users × ~50 leads = 500K rows).
--   The GIN index on tags and partial indexes on status handle query patterns.
--
-- VECTOR INDEX TUNING:
--   If recall drops below 95%, increase ef_construction and m on the HNSW index.
--   Monitor with: SELECT * FROM pg_stat_user_indexes WHERE indexrelname LIKE 'idx_memory%';
