// Supabase Edge Function: nexora-self-dev-worker
// Deploy to existing Supabase project (jhvjozhlbglduqwvfpbv):
//   supabase functions deploy nexora-self-dev-worker
//
// Secrets:
//   SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY (auto-injected)
//   EVOLUTION_CRON_SECRET (set via `supabase secrets set`)
//   NEXORA_ADMIN_EMAIL (defaults to b88207590@gmail.com)

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
  });
}

async function sha256Bytes(input: string): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return new Uint8Array(digest);
}

async function constantTimeEqual(a: string, b: string): Promise<boolean> {
  if (!a || !b) return false;
  const ha = await sha256Bytes(a);
  const hb = await sha256Bytes(b);
  let diff = ha.length ^ hb.length;
  for (let i = 0; i < ha.length; i++) diff |= ha[i] ^ hb[i];
  return diff === 0;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  if (req.method !== 'POST') return jsonResponse({ error: 'Method not allowed' }, 405);

  const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY') || '';
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
  const cronSecret = (Deno.env.get('EVOLUTION_CRON_SECRET') || '').trim();
  const adminEmail = (Deno.env.get('NEXORA_ADMIN_EMAIL') || 'b88207590@gmail.com').trim().toLowerCase();

  if (!supabaseUrl || !serviceKey) {
    return jsonResponse({ error: 'Missing Supabase server configuration.' }, 500);
  }

  const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.get('Authorization') || '')?.[1]?.trim() || '';
  if (!bearer) return jsonResponse({ error: 'Missing Bearer authorization.' }, 401);

  const isCron = cronSecret ? await constantTimeEqual(bearer, cronSecret) : false;
  let actor: 'edge_worker' | 'owner' = 'edge_worker';
  let actorEmail: string | null = null;

  if (!isCron) {
    if (!anonKey) return jsonResponse({ error: 'Unauthorized.' }, 401);
    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: `Bearer ${bearer}` } },
      auth: { persistSession: false },
    });
    const { data, error } = await userClient.auth.getUser();
    if (error || !data?.user?.email || data.user.email.toLowerCase() !== adminEmail) {
      return jsonResponse({ error: 'Owner or valid cron secret required.' }, 403);
    }
    actor = 'owner';
    actorEmail = data.user.email.toLowerCase();
  }

  const admin = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });

  try {
    // Sync newly discovered verified AI updates from Evolution Engine into nexora_feature_discoveries
    const { data: updates, error: updErr } = await admin
      .from('nexora_ai_updates')
      .select('provider_name,domain,title,summary,source_url,content_hash,verification_status,confidence_score')
      .order('discovered_at', { ascending: false })
      .limit(20);

    if (updErr) {
      return jsonResponse({ error: updErr.message }, 500);
    }

    let synced = 0;
    for (const u of updates || []) {
      const cat =
        u.domain === 'coding'
          ? 'coding'
          : u.domain === 'creative'
            ? 'creative_ai'
            : u.domain === 'security'
              ? 'security'
              : 'ai_feature';
      const { error: insErr } = await admin.from('nexora_feature_discoveries').upsert(
        {
          provider_name: u.provider_name,
          capability_category: cat,
          title: u.title,
          summary: u.summary,
          source_url: u.source_url,
          content_hash: u.content_hash,
          verification_status: u.verification_status,
          confidence_score: u.confidence_score,
        },
        { onConflict: 'content_hash', ignoreDuplicates: true },
      );
      if (!insErr) synced += 1;
    }

    // Count unread approval requests awaiting owner review
    const { count: pendingApprovals } = await admin
      .from('nexora_approval_requests')
      .select('id', { count: 'exact', head: true })
      .eq('status', 'pending');

    await admin.from('nexora_audit_logs').insert({
      actor,
      actor_email: actorEmail,
      action: 'selfdev_edge_sync',
      resource_type: 'nexora_feature_discoveries',
      outcome: 'ok',
      detail: `Synced ${synced} update(s); ${pendingApprovals || 0} pending approval request(s).`,
    });

    return jsonResponse({
      ok: true,
      synced,
      pendingApprovals: pendingApprovals || 0,
    });
  } catch (err) {
    return jsonResponse({ error: err instanceof Error ? err.message : 'Worker failure.' }, 500);
  }
});
