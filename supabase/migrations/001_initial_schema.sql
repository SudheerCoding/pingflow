-- Ping Flow Database Schema
-- Migration: 001_initial_schema
-- 
-- This sets up the complete database structure for Ping Flow
-- Designed to scale to 10,000+ users
--
-- Run this in your Supabase SQL Editor or as a migration

-- ============================================================================
-- Extensions
-- ============================================================================

-- Enable UUID generation
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- Enable vector similarity search (for RAG/semantic search)
CREATE EXTENSION IF NOT EXISTS "vector";

-- ============================================================================
-- Profiles Table
-- Extends Supabase auth.users with application-specific data
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.profiles (
    id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    email TEXT,
    display_name TEXT,
    avatar_url TEXT,
    timezone TEXT DEFAULT 'UTC',
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

-- Index for email lookups
CREATE INDEX IF NOT EXISTS idx_profiles_email ON public.profiles(email);

-- Enable Row Level Security
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

-- Users can read their own profile
CREATE POLICY "Users can read own profile" ON public.profiles
    FOR SELECT USING (auth.uid() = id);

-- Users can update their own profile
CREATE POLICY "Users can update own profile" ON public.profiles
    FOR UPDATE USING (auth.uid() = id);

-- Service role can insert profiles (for auto-registration from channels)
CREATE POLICY "Service role can insert profiles" ON public.profiles
    FOR INSERT WITH CHECK (true);
    -- Note: This policy allows the service role key to create profiles.
    -- The RLS check is effectively bypassed when using the service role key,
    -- but this policy ensures the anon client + trigger can also insert.

-- ============================================================================
-- Channel Connections Table
-- Links users to their messaging platform accounts
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.channel_connections (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    channel TEXT NOT NULL, -- 'telegram', 'whatsapp', 'discord', 'slack', etc.
    channel_user_id TEXT NOT NULL, -- Platform-specific user ID
    channel_username TEXT, -- @username for display
    display_name TEXT,
    metadata JSONB DEFAULT '{}',
    is_verified BOOLEAN DEFAULT FALSE,
    is_active BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    
    -- Unique constraint: one channel account per platform
    UNIQUE(channel, channel_user_id)
);

-- Indexes for fast lookups
CREATE INDEX IF NOT EXISTS idx_channel_connections_user_id ON public.channel_connections(user_id);
CREATE INDEX IF NOT EXISTS idx_channel_connections_channel_lookup 
    ON public.channel_connections(channel, channel_user_id) WHERE is_active = TRUE;

-- Enable RLS
ALTER TABLE public.channel_connections ENABLE ROW LEVEL SECURITY;

-- Users can read their own connections
CREATE POLICY "Users can read own channel connections" ON public.channel_connections
    FOR SELECT USING (auth.uid() = user_id);

-- Users can manage their own connections
CREATE POLICY "Users can manage own channel connections" ON public.channel_connections
    FOR ALL USING (auth.uid() = user_id);

-- ============================================================================
-- Sessions Table
-- Conversation state per user per channel context
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.sessions (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    session_key TEXT NOT NULL UNIQUE, -- Unique session identifier
    
    -- Channel context
    channel TEXT,
    channel_user_id TEXT,
    thread_id TEXT,
    
    -- Session state
    thinking_level TEXT DEFAULT 'medium', -- off, minimal, low, medium, high, xhigh
    verbose_level BOOLEAN DEFAULT FALSE,
    model TEXT DEFAULT 'anthropic/claude-opus-4-6',
    send_policy TEXT,
    
    -- Delivery context (last message routing)
    last_channel TEXT,
    last_to TEXT,
    last_account_id TEXT,
    last_thread_id TEXT,
    
    -- Metadata
    display_name TEXT,
    metadata JSONB DEFAULT '{}',
    token_count INTEGER DEFAULT 0,
    message_count INTEGER DEFAULT 0,
    
    -- Timestamps
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    last_active_at TIMESTAMPTZ DEFAULT NOW()
);

-- Indexes
CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON public.sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_session_key ON public.sessions(session_key);
CREATE INDEX IF NOT EXISTS idx_sessions_channel_lookup 
    ON public.sessions(channel, channel_user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_last_active 
    ON public.sessions(last_active_at DESC);

-- Enable RLS
ALTER TABLE public.sessions ENABLE ROW LEVEL SECURITY;

-- Users can read their own sessions
CREATE POLICY "Users can read own sessions" ON public.sessions
    FOR SELECT USING (auth.uid() = user_id);

-- Users can manage their own sessions
CREATE POLICY "Users can manage own sessions" ON public.sessions
    FOR ALL USING (auth.uid() = user_id);

-- ============================================================================
-- Messages Table
-- Full conversation history with vector embeddings
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.messages (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    session_id UUID NOT NULL REFERENCES public.sessions(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    
    -- Message content
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
    content TEXT NOT NULL,
    
    -- Channel metadata
    channel TEXT,
    channel_message_id TEXT,
    reply_to_id UUID REFERENCES public.messages(id) ON DELETE SET NULL,
    
    -- AI metadata
    model TEXT,
    token_count INTEGER,
    thinking_tokens INTEGER,
    cost_usd DECIMAL(10, 6),
    
    -- Attachments (images, files, etc.)
    attachments JSONB DEFAULT '[]',
    
    -- Vector embedding for semantic search (1536 dimensions for OpenAI ada-002)
    embedding vector(1536),
    
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

-- Indexes
CREATE INDEX IF NOT EXISTS idx_messages_session_id ON public.messages(session_id);
CREATE INDEX IF NOT EXISTS idx_messages_user_id ON public.messages(user_id);
CREATE INDEX IF NOT EXISTS idx_messages_created_at ON public.messages(created_at DESC);

-- Composite index for session message pagination (most common query pattern)
CREATE INDEX IF NOT EXISTS idx_messages_session_created 
    ON public.messages(session_id, created_at DESC);

-- Composite index for daily token counting (used for rate limiting)
CREATE INDEX IF NOT EXISTS idx_messages_user_daily 
    ON public.messages(user_id, created_at DESC)
    WHERE role = 'assistant';

-- Composite index for monthly cost aggregation
CREATE INDEX IF NOT EXISTS idx_messages_user_cost
    ON public.messages(user_id, created_at)
    WHERE cost_usd IS NOT NULL;

-- HNSW index for fast vector similarity search
CREATE INDEX IF NOT EXISTS idx_messages_embedding ON public.messages 
    USING hnsw (embedding vector_cosine_ops)
    WITH (m = 16, ef_construction = 64);

-- Enable RLS
ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;

-- Users can read their own messages
CREATE POLICY "Users can read own messages" ON public.messages
    FOR SELECT USING (auth.uid() = user_id);

-- Users can insert their own messages
CREATE POLICY "Users can insert own messages" ON public.messages
    FOR INSERT WITH CHECK (auth.uid() = user_id);

-- ============================================================================
-- User Settings Table
-- Per-user configuration and preferences
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.user_settings (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE UNIQUE,
    
    -- AI preferences
    default_model TEXT DEFAULT 'anthropic/claude-opus-4-6',
    default_thinking_level TEXT DEFAULT 'medium',
    system_prompt TEXT,
    
    -- Usage limits
    daily_message_limit INTEGER DEFAULT 100,
    monthly_cost_limit_usd DECIMAL(10, 2) DEFAULT 50.00,
    
    -- Feature flags
    features JSONB DEFAULT '{
        "webSearch": true,
        "imageUnderstanding": true,
        "voiceMessages": true,
        "codeExecution": false
    }',
    
    -- Raw config for advanced users
    raw_config JSONB DEFAULT '{}',
    
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

-- Index
CREATE INDEX IF NOT EXISTS idx_user_settings_user_id ON public.user_settings(user_id);

-- Enable RLS
ALTER TABLE public.user_settings ENABLE ROW LEVEL SECURITY;

-- Users can read/update their own settings
CREATE POLICY "Users can manage own settings" ON public.user_settings
    FOR ALL USING (auth.uid() = user_id);

-- ============================================================================
-- Usage Tracking Table
-- Analytics and billing data per user per day
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.usage_tracking (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    date DATE NOT NULL DEFAULT CURRENT_DATE,
    
    -- Counts
    message_count INTEGER DEFAULT 0,
    token_count_input INTEGER DEFAULT 0,
    token_count_output INTEGER DEFAULT 0,
    
    -- Cost
    cost_usd DECIMAL(10, 6) DEFAULT 0,
    
    -- Model breakdown
    model_usage JSONB DEFAULT '{}',
    
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    
    -- One row per user per day
    UNIQUE(user_id, date)
);

-- Indexes
CREATE INDEX IF NOT EXISTS idx_usage_tracking_user_date 
    ON public.usage_tracking(user_id, date DESC);

-- Enable RLS
ALTER TABLE public.usage_tracking ENABLE ROW LEVEL SECURITY;

-- Users can read their own usage
CREATE POLICY "Users can read own usage" ON public.usage_tracking
    FOR SELECT USING (auth.uid() = user_id);

-- ============================================================================
-- API Keys Table
-- User-provided API keys (encrypted)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.api_keys (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    provider TEXT NOT NULL, -- 'anthropic', 'openai', 'google', etc.
    encrypted_key TEXT NOT NULL,
    key_hint TEXT, -- Last 4 characters for display
    is_active BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    
    -- One active key per provider per user (use explicit partial index instead of
    -- partial unique constraint for broader Postgres version compatibility)
    UNIQUE(user_id, provider)
);

-- Partial index for fast lookup of active keys only
CREATE INDEX IF NOT EXISTS idx_api_keys_user_provider_active
    ON public.api_keys(user_id, provider) WHERE is_active = TRUE;

-- Enable RLS
ALTER TABLE public.api_keys ENABLE ROW LEVEL SECURITY;

-- Users can manage their own API keys
CREATE POLICY "Users can manage own API keys" ON public.api_keys
    FOR ALL USING (auth.uid() = user_id);

-- ============================================================================
-- Functions
-- ============================================================================

-- Function: Search messages by semantic similarity
CREATE OR REPLACE FUNCTION public.search_messages(
    query_embedding vector(1536),
    match_count INT DEFAULT 10,
    filter_user_id UUID DEFAULT NULL,
    filter_session_id UUID DEFAULT NULL
)
RETURNS TABLE (
    id UUID,
    content TEXT,
    similarity FLOAT
)
LANGUAGE plpgsql
AS $$
BEGIN
    RETURN QUERY
    SELECT 
        m.id,
        m.content,
        1 - (m.embedding <=> query_embedding) AS similarity
    FROM public.messages m
    WHERE 
        m.embedding IS NOT NULL
        AND (filter_user_id IS NULL OR m.user_id = filter_user_id)
        AND (filter_session_id IS NULL OR m.session_id = filter_session_id)
    ORDER BY m.embedding <=> query_embedding
    LIMIT match_count;
END;
$$;

-- Function: Auto-create profile on user signup
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public
AS $$
BEGIN
    INSERT INTO public.profiles (id, email, display_name)
    VALUES (
        NEW.id,
        NEW.email,
        COALESCE(NEW.raw_user_meta_data->>'display_name', split_part(NEW.email, '@', 1))
    );
    
    -- Also create default settings
    INSERT INTO public.user_settings (user_id)
    VALUES (NEW.id);
    
    RETURN NEW;
END;
$$;

-- Trigger: Create profile when user signs up
DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
    AFTER INSERT ON auth.users
    FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- Function: Update updated_at timestamp
CREATE OR REPLACE FUNCTION public.update_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$;

-- Triggers: Auto-update updated_at
CREATE TRIGGER update_profiles_updated_at
    BEFORE UPDATE ON public.profiles
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();

CREATE TRIGGER update_channel_connections_updated_at
    BEFORE UPDATE ON public.channel_connections
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();

CREATE TRIGGER update_sessions_updated_at
    BEFORE UPDATE ON public.sessions
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();

CREATE TRIGGER update_user_settings_updated_at
    BEFORE UPDATE ON public.user_settings
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();

CREATE TRIGGER update_usage_tracking_updated_at
    BEFORE UPDATE ON public.usage_tracking
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();

CREATE TRIGGER update_api_keys_updated_at
    BEFORE UPDATE ON public.api_keys
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();

-- ============================================================================
-- Helper Functions for Aggregation (avoids full table scans in application code)
-- ============================================================================

-- Function: Upsert daily usage tracking
-- Called after each assistant response to maintain aggregate counters
CREATE OR REPLACE FUNCTION public.upsert_daily_usage(
    p_user_id UUID,
    p_input_tokens INTEGER DEFAULT 0,
    p_output_tokens INTEGER DEFAULT 0,
    p_cost_usd DECIMAL DEFAULT 0,
    p_model TEXT DEFAULT NULL
)
RETURNS VOID
LANGUAGE plpgsql
AS $$
DECLARE
    v_model_usage JSONB;
BEGIN
    -- Build model usage fragment
    IF p_model IS NOT NULL THEN
        v_model_usage := jsonb_build_object(
            p_model, jsonb_build_object(
                'tokens', p_input_tokens + p_output_tokens,
                'cost', p_cost_usd
            )
        );
    ELSE
        v_model_usage := '{}'::jsonb;
    END IF;

    INSERT INTO public.usage_tracking (
        user_id, date, message_count,
        token_count_input, token_count_output,
        cost_usd, model_usage
    ) VALUES (
        p_user_id, CURRENT_DATE, 1,
        p_input_tokens, p_output_tokens,
        p_cost_usd, v_model_usage
    )
    ON CONFLICT (user_id, date) DO UPDATE SET
        message_count = usage_tracking.message_count + 1,
        token_count_input = usage_tracking.token_count_input + EXCLUDED.token_count_input,
        token_count_output = usage_tracking.token_count_output + EXCLUDED.token_count_output,
        cost_usd = usage_tracking.cost_usd + EXCLUDED.cost_usd,
        model_usage = usage_tracking.model_usage || EXCLUDED.model_usage,
        updated_at = NOW();
END;
$$;

GRANT EXECUTE ON FUNCTION public.upsert_daily_usage TO authenticated;

-- ============================================================================
-- Scaling Notes (10,000+ users)
-- ============================================================================
-- 
-- 1. MESSAGES TABLE PARTITIONING:
--    When messages exceed ~10M rows, consider range-partitioning by created_at:
--    ALTER TABLE public.messages RENAME TO messages_old;
--    CREATE TABLE public.messages (LIKE messages_old INCLUDING ALL) PARTITION BY RANGE (created_at);
--    CREATE TABLE messages_2026_q1 PARTITION OF messages FOR VALUES FROM ('2026-01-01') TO ('2026-04-01');
--
-- 2. CONNECTION POOLING:
--    Supabase uses PgBouncer by default. For 10K+ concurrent users, ensure
--    you're on Supabase Pro and using the pooler connection string.
--
-- 3. READ REPLICAS:
--    For read-heavy analytics queries, consider enabling Supabase read replicas.
--
-- 4. VACUUM SCHEDULING:
--    High-write tables (messages, usage_tracking) benefit from aggressive autovacuum.
--    ALTER TABLE public.messages SET (autovacuum_vacuum_scale_factor = 0.05);
--    ALTER TABLE public.usage_tracking SET (autovacuum_vacuum_scale_factor = 0.1);

-- ============================================================================
-- Grants
-- ============================================================================

-- Grant usage to authenticated users
GRANT USAGE ON SCHEMA public TO authenticated;
GRANT ALL ON ALL TABLES IN SCHEMA public TO authenticated;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO authenticated;

-- Grant execute on functions
GRANT EXECUTE ON FUNCTION public.search_messages TO authenticated;

-- ============================================================================
-- Comments
-- ============================================================================

COMMENT ON TABLE public.profiles IS 'User profiles extending Supabase auth';
COMMENT ON TABLE public.channel_connections IS 'Links users to messaging platforms (Telegram, WhatsApp, etc.)';
COMMENT ON TABLE public.sessions IS 'Conversation sessions with state and context';
COMMENT ON TABLE public.messages IS 'Full conversation history with vector embeddings';
COMMENT ON TABLE public.user_settings IS 'Per-user preferences and limits';
COMMENT ON TABLE public.usage_tracking IS 'Daily usage analytics for billing';
COMMENT ON TABLE public.api_keys IS 'User-provided API keys (encrypted)';
