/**
 * Supabase Database Types for Ping Flow
 * 
 * These types define the database schema for:
 * - Users and profiles
 * - Sessions (conversation state)
 * - Messages (conversation history)
 * - User settings (per-user configuration)
 * - Channel connections (Telegram, WhatsApp, etc.)
 * 
 * Designed to scale to 10,000+ users
 * 
 * @module supabase/types
 */

export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[];

export interface Database {
  public: {
    Tables: {
      /**
       * User profiles - extends Supabase auth.users
       * One row per registered user
       */
      profiles: {
        Row: {
          id: string;                    // UUID, references auth.users
          email: string | null;
          display_name: string | null;
          avatar_url: string | null;
          timezone: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id: string;
          email?: string | null;
          display_name?: string | null;
          avatar_url?: string | null;
          timezone?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          email?: string | null;
          display_name?: string | null;
          avatar_url?: string | null;
          timezone?: string | null;
          updated_at?: string;
        };
      };

      /**
       * Channel connections - links users to their messaging accounts
       * e.g., User A's Telegram account, User B's WhatsApp number
       */
      channel_connections: {
        Row: {
          id: string;                    // UUID
          user_id: string;               // References profiles.id
          channel: string;               // 'telegram' | 'whatsapp' | 'discord' | 'slack' | etc.
          channel_user_id: string;       // Telegram user ID, phone number, etc.
          channel_username: string | null; // @username for Telegram
          display_name: string | null;
          metadata: Json | null;         // Channel-specific data
          is_verified: boolean;
          is_active: boolean;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          channel: string;
          channel_user_id: string;
          channel_username?: string | null;
          display_name?: string | null;
          metadata?: Json | null;
          is_verified?: boolean;
          is_active?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          user_id?: string;
          channel?: string;
          channel_user_id?: string;
          channel_username?: string | null;
          display_name?: string | null;
          metadata?: Json | null;
          is_verified?: boolean;
          is_active?: boolean;
          updated_at?: string;
        };
      };

      /**
       * Sessions - conversation context per user per channel
       * Tracks thinking level, model preferences, etc.
       */
      sessions: {
        Row: {
          id: string;                    // UUID
          user_id: string;               // References profiles.id
          session_key: string;           // Unique session identifier (channel:user:thread)
          channel: string | null;
          channel_user_id: string | null;
          thread_id: string | null;
          
          // Session state
          thinking_level: string | null; // 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh'
          verbose_level: boolean | null;
          model: string | null;          // e.g., 'anthropic/claude-opus-4-6'
          send_policy: string | null;
          
          // Delivery context
          last_channel: string | null;
          last_to: string | null;
          last_account_id: string | null;
          last_thread_id: string | null;
          
          // Metadata
          display_name: string | null;
          metadata: Json | null;
          token_count: number | null;
          message_count: number | null;
          
          created_at: string;
          updated_at: string;
          last_active_at: string | null;
        };
        Insert: {
          id?: string;
          user_id: string;
          session_key: string;
          channel?: string | null;
          channel_user_id?: string | null;
          thread_id?: string | null;
          thinking_level?: string | null;
          verbose_level?: boolean | null;
          model?: string | null;
          send_policy?: string | null;
          last_channel?: string | null;
          last_to?: string | null;
          last_account_id?: string | null;
          last_thread_id?: string | null;
          display_name?: string | null;
          metadata?: Json | null;
          token_count?: number | null;
          message_count?: number | null;
          created_at?: string;
          updated_at?: string;
          last_active_at?: string | null;
        };
        Update: {
          user_id?: string;
          session_key?: string;
          channel?: string | null;
          channel_user_id?: string | null;
          thread_id?: string | null;
          thinking_level?: string | null;
          verbose_level?: boolean | null;
          model?: string | null;
          send_policy?: string | null;
          last_channel?: string | null;
          last_to?: string | null;
          last_account_id?: string | null;
          last_thread_id?: string | null;
          display_name?: string | null;
          metadata?: Json | null;
          token_count?: number | null;
          message_count?: number | null;
          updated_at?: string;
          last_active_at?: string | null;
        };
      };

      /**
       * Messages - conversation history
       * Stores all messages for context retrieval and analytics
       */
      messages: {
        Row: {
          id: string;                    // UUID
          session_id: string;            // References sessions.id
          user_id: string;               // References profiles.id
          role: string;                  // 'user' | 'assistant' | 'system'
          content: string;
          
          // Message metadata
          channel: string | null;
          channel_message_id: string | null;
          reply_to_id: string | null;    // References messages.id
          
          // AI metadata
          model: string | null;
          token_count: number | null;
          thinking_tokens: number | null;
          cost_usd: number | null;
          
          // Media
          attachments: Json | null;      // Array of attachment objects
          
          // Vector embedding for semantic search
          embedding: string | null;      // pgvector type (stored as string)
          
          created_at: string;
        };
        Insert: {
          id?: string;
          session_id: string;
          user_id: string;
          role: string;
          content: string;
          channel?: string | null;
          channel_message_id?: string | null;
          reply_to_id?: string | null;
          model?: string | null;
          token_count?: number | null;
          thinking_tokens?: number | null;
          cost_usd?: number | null;
          attachments?: Json | null;
          embedding?: string | null;
          created_at?: string;
        };
        Update: {
          session_id?: string;
          user_id?: string;
          role?: string;
          content?: string;
          channel?: string | null;
          channel_message_id?: string | null;
          reply_to_id?: string | null;
          model?: string | null;
          token_count?: number | null;
          thinking_tokens?: number | null;
          cost_usd?: number | null;
          attachments?: Json | null;
          embedding?: string | null;
        };
      };

      /**
       * User settings - per-user configuration
       * Stores AI preferences, channel settings, etc.
       */
      user_settings: {
        Row: {
          id: string;                    // UUID
          user_id: string;               // References profiles.id (unique)
          
          // AI preferences
          default_model: string | null;
          default_thinking_level: string | null;
          system_prompt: string | null;
          
          // Usage limits
          daily_message_limit: number | null;
          monthly_cost_limit_usd: number | null;
          
          // Feature flags
          features: Json | null;
          
          // Raw config (for advanced users)
          raw_config: Json | null;
          
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          default_model?: string | null;
          default_thinking_level?: string | null;
          system_prompt?: string | null;
          daily_message_limit?: number | null;
          monthly_cost_limit_usd?: number | null;
          features?: Json | null;
          raw_config?: Json | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          user_id?: string;
          default_model?: string | null;
          default_thinking_level?: string | null;
          system_prompt?: string | null;
          daily_message_limit?: number | null;
          monthly_cost_limit_usd?: number | null;
          features?: Json | null;
          raw_config?: Json | null;
          updated_at?: string;
        };
      };

      /**
       * Usage tracking - analytics and billing
       * Tracks API usage per user per day
       */
      usage_tracking: {
        Row: {
          id: string;                    // UUID
          user_id: string;               // References profiles.id
          date: string;                  // Date (YYYY-MM-DD)
          
          // Counts
          message_count: number;
          token_count_input: number;
          token_count_output: number;
          
          // Cost
          cost_usd: number;
          
          // Breakdown by model
          model_usage: Json | null;      // { "claude-opus-4": { tokens: 1000, cost: 0.05 } }
          
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          date: string;
          message_count?: number;
          token_count_input?: number;
          token_count_output?: number;
          cost_usd?: number;
          model_usage?: Json | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          user_id?: string;
          date?: string;
          message_count?: number;
          token_count_input?: number;
          token_count_output?: number;
          cost_usd?: number;
          model_usage?: Json | null;
          updated_at?: string;
        };
      };

      /**
       * API keys - user's own API keys (encrypted)
       * Allows users to bring their own Claude/OpenAI keys
       */
      api_keys: {
        Row: {
          id: string;                    // UUID
          user_id: string;               // References profiles.id
          provider: string;              // 'anthropic' | 'openai' | 'google' | etc.
          encrypted_key: string;         // Encrypted API key
          key_hint: string | null;       // Last 4 chars for display
          is_active: boolean;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          provider: string;
          encrypted_key: string;
          key_hint?: string | null;
          is_active?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          user_id?: string;
          provider?: string;
          encrypted_key?: string;
          key_hint?: string | null;
          is_active?: boolean;
          updated_at?: string;
        };
      };

      /**
       * Users - Ping Flow product-level user data
       * Extends profiles with Telegram identity, subscription, referrals
       */
      users: {
        Row: {
          id: string;
          telegram_user_id: number | null;
          telegram_username: string | null;
          telegram_first_name: string | null;
          telegram_last_name: string | null;
          telegram_photo_url: string | null;
          telegram_language: string | null;
          subscription_tier: 'free' | 'pro' | 'team' | 'enterprise';
          onboarding_step: string | null;
          is_bot_blocked: boolean;
          referred_by: string | null;
          referral_code: string | null;
          referral_count: number;
          company_name: string | null;
          job_title: string | null;
          industry: string | null;
          timezone: string | null;
          locale: string | null;
          total_messages: number;
          total_tokens_used: number;
          total_cost_usd: number;
          last_active_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id: string;
          telegram_user_id?: number | null;
          telegram_username?: string | null;
          telegram_first_name?: string | null;
          telegram_last_name?: string | null;
          telegram_photo_url?: string | null;
          telegram_language?: string | null;
          subscription_tier?: 'free' | 'pro' | 'team' | 'enterprise';
          onboarding_step?: string | null;
          is_bot_blocked?: boolean;
          referred_by?: string | null;
          referral_code?: string | null;
          referral_count?: number;
          company_name?: string | null;
          job_title?: string | null;
          industry?: string | null;
          timezone?: string | null;
          locale?: string | null;
          total_messages?: number;
          total_tokens_used?: number;
          total_cost_usd?: number;
          last_active_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          telegram_user_id?: number | null;
          telegram_username?: string | null;
          telegram_first_name?: string | null;
          telegram_last_name?: string | null;
          telegram_photo_url?: string | null;
          telegram_language?: string | null;
          subscription_tier?: 'free' | 'pro' | 'team' | 'enterprise';
          onboarding_step?: string | null;
          is_bot_blocked?: boolean;
          referred_by?: string | null;
          referral_code?: string | null;
          referral_count?: number;
          company_name?: string | null;
          job_title?: string | null;
          industry?: string | null;
          timezone?: string | null;
          locale?: string | null;
          total_messages?: number;
          total_tokens_used?: number;
          total_cost_usd?: number;
          last_active_at?: string | null;
          updated_at?: string;
        };
      };

      /**
       * Leads - CRM-lite pipeline captured from AI conversations
       */
      leads: {
        Row: {
          id: string;
          user_id: string;
          contact_name: string;
          contact_email: string | null;
          contact_phone: string | null;
          contact_company: string | null;
          contact_channel: string | null;
          contact_channel_uid: string | null;
          status: 'new' | 'contacted' | 'qualified' | 'proposal_sent' | 'won' | 'lost' | 'archived';
          source: 'telegram_dm' | 'telegram_group' | 'whatsapp' | 'discord' | 'web_chat' | 'api' | 'manual';
          score: number | null;
          priority: 'low' | 'medium' | 'high' | 'urgent';
          summary: string | null;
          notes: string | null;
          tags: string[];
          intent_signals: Json;
          session_id: string | null;
          first_message_id: string | null;
          next_followup_at: string | null;
          last_contacted_at: string | null;
          estimated_value_usd: number | null;
          metadata: Json;
          created_at: string;
          updated_at: string;
          closed_at: string | null;
        };
        Insert: {
          id?: string;
          user_id: string;
          contact_name: string;
          contact_email?: string | null;
          contact_phone?: string | null;
          contact_company?: string | null;
          contact_channel?: string | null;
          contact_channel_uid?: string | null;
          status?: 'new' | 'contacted' | 'qualified' | 'proposal_sent' | 'won' | 'lost' | 'archived';
          source?: 'telegram_dm' | 'telegram_group' | 'whatsapp' | 'discord' | 'web_chat' | 'api' | 'manual';
          score?: number | null;
          priority?: 'low' | 'medium' | 'high' | 'urgent';
          summary?: string | null;
          notes?: string | null;
          tags?: string[];
          intent_signals?: Json;
          session_id?: string | null;
          first_message_id?: string | null;
          next_followup_at?: string | null;
          last_contacted_at?: string | null;
          estimated_value_usd?: number | null;
          metadata?: Json;
          created_at?: string;
          updated_at?: string;
          closed_at?: string | null;
        };
        Update: {
          user_id?: string;
          contact_name?: string;
          contact_email?: string | null;
          contact_phone?: string | null;
          contact_company?: string | null;
          contact_channel?: string | null;
          contact_channel_uid?: string | null;
          status?: 'new' | 'contacted' | 'qualified' | 'proposal_sent' | 'won' | 'lost' | 'archived';
          source?: 'telegram_dm' | 'telegram_group' | 'whatsapp' | 'discord' | 'web_chat' | 'api' | 'manual';
          score?: number | null;
          priority?: 'low' | 'medium' | 'high' | 'urgent';
          summary?: string | null;
          notes?: string | null;
          tags?: string[];
          intent_signals?: Json;
          session_id?: string | null;
          first_message_id?: string | null;
          next_followup_at?: string | null;
          last_contacted_at?: string | null;
          estimated_value_usd?: number | null;
          metadata?: Json;
          updated_at?: string;
          closed_at?: string | null;
        };
      };

      /**
       * Memory - long-term per-user knowledge base for personalised AI
       */
      memory: {
        Row: {
          id: string;
          user_id: string;
          content: string;
          memory_type: 'fact' | 'preference' | 'instruction' | 'summary' | 'context' | 'relationship' | 'feedback';
          source: 'ai_extracted' | 'user_explicit' | 'system' | 'api';
          category: string | null;
          tags: string[];
          importance: number;
          session_id: string | null;
          message_id: string | null;
          extracted_from: string | null;
          embedding: string | null;
          is_active: boolean;
          expires_at: string | null;
          access_count: number;
          last_accessed_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          content: string;
          memory_type?: 'fact' | 'preference' | 'instruction' | 'summary' | 'context' | 'relationship' | 'feedback';
          source?: 'ai_extracted' | 'user_explicit' | 'system' | 'api';
          category?: string | null;
          tags?: string[];
          importance?: number;
          session_id?: string | null;
          message_id?: string | null;
          extracted_from?: string | null;
          embedding?: string | null;
          is_active?: boolean;
          expires_at?: string | null;
          access_count?: number;
          last_accessed_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          user_id?: string;
          content?: string;
          memory_type?: 'fact' | 'preference' | 'instruction' | 'summary' | 'context' | 'relationship' | 'feedback';
          source?: 'ai_extracted' | 'user_explicit' | 'system' | 'api';
          category?: string | null;
          tags?: string[];
          importance?: number;
          session_id?: string | null;
          message_id?: string | null;
          extracted_from?: string | null;
          embedding?: string | null;
          is_active?: boolean;
          expires_at?: string | null;
          access_count?: number;
          last_accessed_at?: string | null;
          updated_at?: string;
        };
      };

      /**
       * Credits - per-user monthly credit balance for usage-based billing
       */
      credits: {
        Row: {
          id: string;
          user_id: string;
          balance: number;
          monthly_quota: number;
          cycle_start: string;
          cycle_end: string;
          tier: 'free' | 'pro' | 'team' | 'enterprise';
          stripe_customer_id: string | null;
          stripe_subscription_id: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          balance?: number;
          monthly_quota?: number;
          cycle_start?: string;
          cycle_end?: string;
          tier?: 'free' | 'pro' | 'team' | 'enterprise';
          stripe_customer_id?: string | null;
          stripe_subscription_id?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          user_id?: string;
          balance?: number;
          monthly_quota?: number;
          cycle_start?: string;
          cycle_end?: string;
          tier?: 'free' | 'pro' | 'team' | 'enterprise';
          stripe_customer_id?: string | null;
          stripe_subscription_id?: string | null;
          updated_at?: string;
        };
      };

      /**
       * Credit transactions - audit log of every credit change
       */
      credit_transactions: {
        Row: {
          id: string;
          user_id: string;
          action: 'consume' | 'refund' | 'reset' | 'bonus' | 'upgrade' | 'manual';
          amount: number;
          balance_before: number;
          balance_after: number;
          description: string | null;
          reference_type: string | null;
          reference_id: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          action: 'consume' | 'refund' | 'reset' | 'bonus' | 'upgrade' | 'manual';
          amount: number;
          balance_before: number;
          balance_after: number;
          description?: string | null;
          reference_type?: string | null;
          reference_id?: string | null;
          created_at?: string;
        };
        Update: {
          user_id?: string;
          action?: 'consume' | 'refund' | 'reset' | 'bonus' | 'upgrade' | 'manual';
          amount?: number;
          balance_before?: number;
          balance_after?: number;
          description?: string | null;
          reference_type?: string | null;
          reference_id?: string | null;
        };
      };

      /**
       * Stripe events - idempotent webhook event log
       */
      stripe_events: {
        Row: {
          id: string;
          event_type: string;
          payload: Json;
          processed: boolean;
          processed_at: string | null;
          error: string | null;
          created_at: string;
        };
        Insert: {
          id: string;
          event_type: string;
          payload: Json;
          processed?: boolean;
          processed_at?: string | null;
          error?: string | null;
          created_at?: string;
        };
        Update: {
          event_type?: string;
          payload?: Json;
          processed?: boolean;
          processed_at?: string | null;
          error?: string | null;
        };
      };
    };

    Views: {};
    
    Functions: {
      /**
       * Search messages by semantic similarity
       */
      search_messages: {
        Args: {
          query_embedding: string;
          match_count: number;
          filter_user_id?: string;
          filter_session_id?: string;
        };
        Returns: {
          id: string;
          content: string;
          similarity: number;
        }[];
      };
      /**
       * Search memory by semantic similarity
       */
      search_memory: {
        Args: {
          p_query_embedding: string;
          p_user_id: string;
          p_match_count?: number;
          p_min_importance?: number;
          p_memory_types?: string[];
        };
        Returns: {
          id: string;
          content: string;
          memory_type: string;
          category: string | null;
          importance: number;
          similarity: number;
          created_at: string;
        }[];
      };
      /**
       * Upsert a lead (idempotent by channel + channel_uid)
       */
      upsert_lead: {
        Args: {
          p_user_id: string;
          p_contact_name: string;
          p_contact_channel: string;
          p_contact_channel_uid: string;
          p_source?: string;
          p_summary?: string;
          p_score?: number;
          p_session_id?: string;
          p_message_id?: string;
          p_intent_signal?: Json;
        };
        Returns: string;
      };
      /**
       * Increment user aggregate stats
       */
      increment_user_stats: {
        Args: {
          p_user_id: string;
          p_messages?: number;
          p_tokens?: number;
          p_cost_usd?: number;
        };
        Returns: void;
      };
      /**
       * Check if user has enough credits
       */
      has_credits: {
        Args: {
          p_user_id: string;
          p_amount?: number;
        };
        Returns: boolean;
      };
      /**
       * Consume credits atomically with audit trail
       */
      consume_credits: {
        Args: {
          p_user_id: string;
          p_amount: number;
          p_description?: string;
          p_ref_type?: string;
          p_ref_id?: string;
        };
        Returns: Json;
      };
      /**
       * Reset credits for a new billing cycle
       */
      reset_credits: {
        Args: {
          p_user_id: string;
          p_new_tier?: string;
          p_stripe_customer_id?: string;
          p_stripe_subscription_id?: string;
        };
        Returns: Json;
      };
      /**
       * Get credit summary for a user
       */
      get_credit_summary: {
        Args: {
          p_user_id: string;
        };
        Returns: Json;
      };
    };
    
    Enums: {
      lead_status: 'new' | 'contacted' | 'qualified' | 'proposal_sent' | 'won' | 'lost' | 'archived';
      lead_source: 'telegram_dm' | 'telegram_group' | 'whatsapp' | 'discord' | 'web_chat' | 'api' | 'manual';
      memory_type: 'fact' | 'preference' | 'instruction' | 'summary' | 'context' | 'relationship' | 'feedback';
      memory_source: 'ai_extracted' | 'user_explicit' | 'system' | 'api';
      credit_action: 'consume' | 'refund' | 'reset' | 'bonus' | 'upgrade' | 'manual';
    };
  };
}

/**
 * Convenience type exports
 */
export type Profile = Database["public"]["Tables"]["profiles"]["Row"];
export type ProfileInsert = Database["public"]["Tables"]["profiles"]["Insert"];
export type ProfileUpdate = Database["public"]["Tables"]["profiles"]["Update"];

export type ChannelConnection = Database["public"]["Tables"]["channel_connections"]["Row"];
export type ChannelConnectionInsert = Database["public"]["Tables"]["channel_connections"]["Insert"];
export type ChannelConnectionUpdate = Database["public"]["Tables"]["channel_connections"]["Update"];

export type Session = Database["public"]["Tables"]["sessions"]["Row"];
export type SessionInsert = Database["public"]["Tables"]["sessions"]["Insert"];
export type SessionUpdate = Database["public"]["Tables"]["sessions"]["Update"];

export type Message = Database["public"]["Tables"]["messages"]["Row"];
export type MessageInsert = Database["public"]["Tables"]["messages"]["Insert"];
export type MessageUpdate = Database["public"]["Tables"]["messages"]["Update"];

export type UserSettings = Database["public"]["Tables"]["user_settings"]["Row"];
export type UserSettingsInsert = Database["public"]["Tables"]["user_settings"]["Insert"];
export type UserSettingsUpdate = Database["public"]["Tables"]["user_settings"]["Update"];

export type UsageTracking = Database["public"]["Tables"]["usage_tracking"]["Row"];
export type UsageTrackingInsert = Database["public"]["Tables"]["usage_tracking"]["Insert"];
export type UsageTrackingUpdate = Database["public"]["Tables"]["usage_tracking"]["Update"];

export type ApiKey = Database["public"]["Tables"]["api_keys"]["Row"];
export type ApiKeyInsert = Database["public"]["Tables"]["api_keys"]["Insert"];
export type ApiKeyUpdate = Database["public"]["Tables"]["api_keys"]["Update"];

export type PingFlowUser = Database["public"]["Tables"]["users"]["Row"];
export type PingFlowUserInsert = Database["public"]["Tables"]["users"]["Insert"];
export type PingFlowUserUpdate = Database["public"]["Tables"]["users"]["Update"];

export type Lead = Database["public"]["Tables"]["leads"]["Row"];
export type LeadInsert = Database["public"]["Tables"]["leads"]["Insert"];
export type LeadUpdate = Database["public"]["Tables"]["leads"]["Update"];

export type Memory = Database["public"]["Tables"]["memory"]["Row"];
export type MemoryInsert = Database["public"]["Tables"]["memory"]["Insert"];
export type MemoryUpdate = Database["public"]["Tables"]["memory"]["Update"];

export type Credits = Database["public"]["Tables"]["credits"]["Row"];
export type CreditsInsert = Database["public"]["Tables"]["credits"]["Insert"];
export type CreditsUpdate = Database["public"]["Tables"]["credits"]["Update"];

export type CreditTransaction = Database["public"]["Tables"]["credit_transactions"]["Row"];
export type CreditTransactionInsert = Database["public"]["Tables"]["credit_transactions"]["Insert"];
export type CreditTransactionUpdate = Database["public"]["Tables"]["credit_transactions"]["Update"];

export type StripeEvent = Database["public"]["Tables"]["stripe_events"]["Row"];
export type StripeEventInsert = Database["public"]["Tables"]["stripe_events"]["Insert"];
export type StripeEventUpdate = Database["public"]["Tables"]["stripe_events"]["Update"];
