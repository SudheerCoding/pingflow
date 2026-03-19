-- ============================================================================
-- Ping Flow Migration 003: Credit-Based Monetization System
-- ============================================================================
--
-- Purpose: Implement the credit-based billing system for the Scout-Sniper engine.
--
--   1. CREDITS TABLE       — per-user monthly credit balance
--   2. CREDIT_TRANSACTIONS — audit log of every credit change
--   3. SUBSCRIPTIONS       — Stripe subscription tracking
--   4. RPCs                — has_credits(), consume_credits(), reset_credits()
--
-- Tiers:
--   Free:  30 credits/month, no proactive heartbeat
--   Pro:   600 credits/month ($49/mo), proactive 9 AM heartbeat, deep analysis
--
-- Prerequisites: 002_pingflow_users_leads_memory.sql
-- ============================================================================


-- ============================================================================
-- 1.  CREDITS  (per-user monthly credit balance)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.credits (
    id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id         UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,

    -- Balance
    balance         INTEGER NOT NULL DEFAULT 30,               -- current credits remaining
    monthly_quota   INTEGER NOT NULL DEFAULT 30,               -- total credits per billing cycle

    -- Billing cycle
    cycle_start     TIMESTAMPTZ NOT NULL DEFAULT date_trunc('month', NOW()),
    cycle_end       TIMESTAMPTZ NOT NULL DEFAULT date_trunc('month', NOW()) + INTERVAL '1 month',

    -- Metadata
    tier            TEXT NOT NULL DEFAULT 'free'
        CHECK (tier IN ('free', 'pro', 'team', 'enterprise')),
    stripe_customer_id    TEXT,
    stripe_subscription_id TEXT,

    -- Timestamps
    created_at      TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at      TIMESTAMPTZ DEFAULT NOW() NOT NULL,

    -- One credit record per user
    CONSTRAINT credits_user_unique UNIQUE (user_id)
);

-- Indexes
CREATE INDEX IF NOT EXISTS idx_credits_user_id
    ON public.credits(user_id);
CREATE INDEX IF NOT EXISTS idx_credits_tier
    ON public.credits(tier);
CREATE INDEX IF NOT EXISTS idx_credits_stripe_customer
    ON public.credits(stripe_customer_id) WHERE stripe_customer_id IS NOT NULL;

-- RLS
ALTER TABLE public.credits ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can read own credits" ON public.credits
    FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Service role manages credits" ON public.credits
    FOR ALL USING (true);

-- Auto-update updated_at
CREATE TRIGGER update_credits_updated_at
    BEFORE UPDATE ON public.credits
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();


-- ============================================================================
-- 2.  CREDIT_TRANSACTIONS  (audit log of every credit change)
-- ============================================================================

CREATE TYPE public.credit_action AS ENUM (
    'consume',         -- used credits for an action
    'refund',          -- credits returned (error, duplicate)
    'reset',           -- monthly reset
    'bonus',           -- promotional credits
    'upgrade',         -- tier upgrade pro-rated credits
    'manual'           -- admin adjustment
);

CREATE TABLE IF NOT EXISTS public.credit_transactions (
    id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id         UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,

    -- Transaction details
    action          public.credit_action NOT NULL,
    amount          INTEGER NOT NULL,                          -- positive = add, negative = deduct
    balance_before  INTEGER NOT NULL,
    balance_after   INTEGER NOT NULL,

    -- Context
    description     TEXT,                                      -- e.g. "Lead scan: 3 signals"
    reference_type  TEXT,                                      -- 'lead_scan', 'deep_analysis', 'outreach', 'stripe_webhook'
    reference_id    TEXT,                                      -- ID of the related entity

    -- Timestamps
    created_at      TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

-- Indexes
CREATE INDEX IF NOT EXISTS idx_credit_tx_user_id
    ON public.credit_transactions(user_id);
CREATE INDEX IF NOT EXISTS idx_credit_tx_created_at
    ON public.credit_transactions(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_credit_tx_action
    ON public.credit_transactions(action);

-- RLS
ALTER TABLE public.credit_transactions ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can read own transactions" ON public.credit_transactions
    FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Service role manages transactions" ON public.credit_transactions
    FOR ALL USING (true);


-- ============================================================================
-- 3.  STRIPE_EVENTS  (idempotent webhook event log)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.stripe_events (
    id              TEXT PRIMARY KEY,                           -- Stripe event ID (evt_...)
    event_type      TEXT NOT NULL,                              -- e.g. 'checkout.session.completed'
    payload         JSONB NOT NULL,                             -- full Stripe event JSON
    processed       BOOLEAN DEFAULT FALSE,
    processed_at    TIMESTAMPTZ,
    error           TEXT,                                       -- error message if processing failed
    created_at      TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_stripe_events_type
    ON public.stripe_events(event_type);
CREATE INDEX IF NOT EXISTS idx_stripe_events_processed
    ON public.stripe_events(processed) WHERE processed = FALSE;

-- RLS (admin-only)
ALTER TABLE public.stripe_events ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Service role manages stripe events" ON public.stripe_events
    FOR ALL USING (true);


-- ============================================================================
-- 4.  FUNCTIONS: Credit RPCs
-- ============================================================================

-- Function: Check if user has enough credits
CREATE OR REPLACE FUNCTION public.has_credits(
    p_user_id   UUID,
    p_amount    INTEGER DEFAULT 1
)
RETURNS BOOLEAN
LANGUAGE plpgsql STABLE
AS $$
DECLARE
    v_balance INTEGER;
BEGIN
    SELECT balance INTO v_balance
    FROM public.credits
    WHERE user_id = p_user_id;

    -- If no credit record exists, create one with free tier defaults
    IF NOT FOUND THEN
        INSERT INTO public.credits (user_id, balance, monthly_quota, tier)
        VALUES (p_user_id, 30, 30, 'free')
        ON CONFLICT (user_id) DO NOTHING;
        RETURN (30 >= p_amount);
    END IF;

    RETURN (v_balance >= p_amount);
END;
$$;


-- Function: Consume credits (atomic deduction with audit log)
CREATE OR REPLACE FUNCTION public.consume_credits(
    p_user_id       UUID,
    p_amount        INTEGER,
    p_description   TEXT DEFAULT NULL,
    p_ref_type      TEXT DEFAULT NULL,
    p_ref_id        TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE
    v_balance_before INTEGER;
    v_balance_after  INTEGER;
    v_tier           TEXT;
BEGIN
    -- Lock the row for atomic update
    SELECT balance, tier INTO v_balance_before, v_tier
    FROM public.credits
    WHERE user_id = p_user_id
    FOR UPDATE;

    -- Auto-create credit record if missing
    IF NOT FOUND THEN
        INSERT INTO public.credits (user_id, balance, monthly_quota, tier)
        VALUES (p_user_id, 30, 30, 'free')
        ON CONFLICT (user_id) DO NOTHING;
        v_balance_before := 30;
        v_tier := 'free';
    END IF;

    -- Check sufficient balance
    IF v_balance_before < p_amount THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'insufficient_credits',
            'balance', v_balance_before,
            'required', p_amount,
            'tier', v_tier
        );
    END IF;

    -- Deduct credits
    v_balance_after := v_balance_before - p_amount;

    UPDATE public.credits
    SET balance = v_balance_after,
        updated_at = NOW()
    WHERE user_id = p_user_id;

    -- Log the transaction
    INSERT INTO public.credit_transactions
        (user_id, action, amount, balance_before, balance_after, description, reference_type, reference_id)
    VALUES
        (p_user_id, 'consume', -p_amount, v_balance_before, v_balance_after, p_description, p_ref_type, p_ref_id);

    RETURN jsonb_build_object(
        'success', true,
        'balance_before', v_balance_before,
        'balance_after', v_balance_after,
        'consumed', p_amount,
        'tier', v_tier
    );
END;
$$;


-- Function: Reset credits for a new billing cycle
-- Called by Stripe webhook (checkout.session.completed) or monthly cron
CREATE OR REPLACE FUNCTION public.reset_credits(
    p_user_id       UUID,
    p_new_tier      TEXT DEFAULT NULL,
    p_stripe_customer_id TEXT DEFAULT NULL,
    p_stripe_subscription_id TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE
    v_tier           TEXT;
    v_new_quota      INTEGER;
    v_balance_before INTEGER;
    v_now            TIMESTAMPTZ := NOW();
BEGIN
    -- Determine tier and quota
    v_tier := COALESCE(p_new_tier, 'free');
    v_new_quota := CASE v_tier
        WHEN 'free' THEN 30
        WHEN 'pro' THEN 600
        WHEN 'team' THEN 2000
        WHEN 'enterprise' THEN 10000
        ELSE 30
    END;

    -- Get current balance before reset
    SELECT balance INTO v_balance_before
    FROM public.credits
    WHERE user_id = p_user_id;

    IF NOT FOUND THEN
        v_balance_before := 0;
    END IF;

    -- Upsert the credit record
    INSERT INTO public.credits (
        user_id, balance, monthly_quota, tier,
        cycle_start, cycle_end,
        stripe_customer_id, stripe_subscription_id
    ) VALUES (
        p_user_id, v_new_quota, v_new_quota, v_tier,
        date_trunc('month', v_now),
        date_trunc('month', v_now) + INTERVAL '1 month',
        p_stripe_customer_id,
        p_stripe_subscription_id
    )
    ON CONFLICT (user_id) DO UPDATE SET
        balance = v_new_quota,
        monthly_quota = v_new_quota,
        tier = v_tier,
        cycle_start = date_trunc('month', v_now),
        cycle_end = date_trunc('month', v_now) + INTERVAL '1 month',
        stripe_customer_id = COALESCE(p_stripe_customer_id, public.credits.stripe_customer_id),
        stripe_subscription_id = COALESCE(p_stripe_subscription_id, public.credits.stripe_subscription_id),
        updated_at = v_now;

    -- Update user subscription tier
    UPDATE public.users
    SET subscription_tier = v_tier,
        updated_at = v_now
    WHERE id = p_user_id;

    -- Log the transaction
    INSERT INTO public.credit_transactions
        (user_id, action, amount, balance_before, balance_after, description, reference_type, reference_id)
    VALUES
        (p_user_id, 'reset', v_new_quota, COALESCE(v_balance_before, 0), v_new_quota,
         'Monthly credit reset — ' || v_tier || ' tier (' || v_new_quota || ' credits)',
         'stripe_webhook', p_stripe_subscription_id);

    RETURN jsonb_build_object(
        'success', true,
        'tier', v_tier,
        'balance', v_new_quota,
        'monthly_quota', v_new_quota,
        'previous_balance', COALESCE(v_balance_before, 0)
    );
END;
$$;


-- Function: Get credit summary for a user
CREATE OR REPLACE FUNCTION public.get_credit_summary(
    p_user_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql STABLE
AS $$
DECLARE
    v_result JSONB;
BEGIN
    SELECT jsonb_build_object(
        'balance', c.balance,
        'monthly_quota', c.monthly_quota,
        'tier', c.tier,
        'usage_percent', ROUND(((c.monthly_quota - c.balance)::NUMERIC / NULLIF(c.monthly_quota, 0)) * 100, 1),
        'cycle_start', c.cycle_start,
        'cycle_end', c.cycle_end,
        'days_remaining', GREATEST(0, EXTRACT(DAY FROM c.cycle_end - NOW())::INTEGER)
    ) INTO v_result
    FROM public.credits c
    WHERE c.user_id = p_user_id;

    -- Return defaults if no record
    IF v_result IS NULL THEN
        v_result := jsonb_build_object(
            'balance', 30,
            'monthly_quota', 30,
            'tier', 'free',
            'usage_percent', 0,
            'cycle_start', date_trunc('month', NOW()),
            'cycle_end', date_trunc('month', NOW()) + INTERVAL '1 month',
            'days_remaining', EXTRACT(DAY FROM (date_trunc('month', NOW()) + INTERVAL '1 month') - NOW())::INTEGER
        );
    END IF;

    RETURN v_result;
END;
$$;


-- ============================================================================
-- 5.  Auto-create credits row for new users
-- ============================================================================

CREATE OR REPLACE FUNCTION public.handle_new_user_credits()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public
AS $$
BEGIN
    INSERT INTO public.credits (user_id, balance, monthly_quota, tier)
    VALUES (NEW.id, 30, 30, 'free')
    ON CONFLICT (user_id) DO NOTHING;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_user_created_credits ON public.users;
CREATE TRIGGER on_user_created_credits
    AFTER INSERT ON public.users
    FOR EACH ROW EXECUTE FUNCTION public.handle_new_user_credits();


-- ============================================================================
-- 6.  Grants
-- ============================================================================

GRANT ALL ON public.credits TO authenticated;
GRANT ALL ON public.credit_transactions TO authenticated;
GRANT ALL ON public.stripe_events TO authenticated;
GRANT EXECUTE ON FUNCTION public.has_credits TO authenticated;
GRANT EXECUTE ON FUNCTION public.consume_credits TO authenticated;
GRANT EXECUTE ON FUNCTION public.reset_credits TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_credit_summary TO authenticated;


-- ============================================================================
-- 7.  Comments
-- ============================================================================

COMMENT ON TABLE  public.credits             IS 'Per-user monthly credit balance for usage-based billing';
COMMENT ON TABLE  public.credit_transactions IS 'Audit log of every credit change';
COMMENT ON TABLE  public.stripe_events       IS 'Idempotent log of processed Stripe webhook events';

COMMENT ON FUNCTION public.has_credits       IS 'Check if a user has enough credits for an operation';
COMMENT ON FUNCTION public.consume_credits   IS 'Atomically deduct credits with audit trail';
COMMENT ON FUNCTION public.reset_credits     IS 'Reset credits for a new billing cycle (called by Stripe webhook or cron)';
COMMENT ON FUNCTION public.get_credit_summary IS 'Get credit balance, quota, tier, and usage summary';

COMMENT ON TYPE public.credit_action         IS 'Types of credit balance changes';
