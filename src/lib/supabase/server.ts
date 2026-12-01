import { createClient as createSupabaseClient, type SupabaseClient } from '@supabase/supabase-js';

// Singleton instance with connection pooling
let cachedClient: SupabaseClient | null = null;

export function createClient(): SupabaseClient {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;

  if (!cachedClient) {
    cachedClient = createSupabaseClient(supabaseUrl, supabaseKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    });
  }
  return cachedClient;
}

/**
 * 只用來「驗證帳號密碼」的一次性連線（每次呼叫都是新的、用完即丟）。
 *
 * 為什麼不能用 createClient()：那是全站共用的伺服器連線（service role）。
 * 在它上面呼叫 auth.signInWithPassword() 會把登入者的身分存進這條共用連線，
 * 之後同一台伺服器上所有人的寫入都會變成「一般使用者」身分，被 RLS 擋下
 * （錯誤：new row violates row-level security policy）。
 */
export function createAuthCheckClient(): SupabaseClient {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY!;
  return createSupabaseClient(supabaseUrl, supabaseKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}
