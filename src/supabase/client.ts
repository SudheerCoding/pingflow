/**
 * Supabase Client Configuration for Ping Flow
 * 
 * This module provides the Supabase client instance for:
 * - Authentication (user login/signup)
 * - Database operations (sessions, messages, users)
 * - Realtime subscriptions (live updates)
 * 
 * @module supabase/client
 */

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "./types.js";

// Environment validation
function getRequiredEnv(key: string): string {
  const value = process.env[key];
  if (!value) {
    throw new Error(`Missing required environment variable: ${key}`);
  }
  return value;
}

// Lazy initialization to allow env vars to be set at runtime
let supabaseClient: SupabaseClient<Database> | null = null;
let supabaseAdminClient: SupabaseClient<Database> | null = null;

/**
 * Get the Supabase client instance
 * Creates a new client on first call, returns cached instance thereafter
 */
export function getSupabaseClient(): SupabaseClient<Database> {
  if (!supabaseClient) {
    const supabaseUrl = getRequiredEnv("SUPABASE_URL");
    const supabaseAnonKey = getRequiredEnv("SUPABASE_ANON_KEY");
    
    supabaseClient = createClient<Database>(supabaseUrl, supabaseAnonKey, {
      auth: {
        autoRefreshToken: true,
        persistSession: false, // Server-side: no browser session persistence
        detectSessionInUrl: false,
      },
      db: {
        schema: "public",
      },
      global: {
        headers: {
          "x-client-info": "pingflow-server",
        },
      },
    });
  }
  
  return supabaseClient;
}

/**
 * Get a Supabase admin client with service role key
 * Use this for server-side operations that bypass RLS
 * 
 * IMPORTANT: Cached as singleton to avoid creating thousands of connections
 * at scale (10K+ users). Each createClient() opens a new HTTP/WS connection.
 */
export function getSupabaseAdminClient(): SupabaseClient<Database> {
  if (!supabaseAdminClient) {
    const supabaseUrl = getRequiredEnv("SUPABASE_URL");
    const supabaseServiceKey = getRequiredEnv("SUPABASE_SERVICE_ROLE_KEY");
    
    supabaseAdminClient = createClient<Database>(supabaseUrl, supabaseServiceKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
      db: {
        schema: "public",
      },
      global: {
        headers: {
          "x-client-info": "pingflow-server-admin",
        },
      },
    });
  }
  
  return supabaseAdminClient;
}

/**
 * Reset the client (useful for testing)
 */
/**
 * Reset both clients (useful for testing or credential rotation)
 */
export function resetSupabaseClient(): void {
  supabaseClient = null;
  supabaseAdminClient = null;
}

export type { SupabaseClient, Database };
