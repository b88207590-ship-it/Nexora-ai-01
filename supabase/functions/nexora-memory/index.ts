// Supabase Edge Function: nexora-memory
// Deploy to existing Supabase project (jhvjozhlbglduqwvfpbv):
//   supabase functions deploy nexora-memory
// Required Edge Function Secrets: SUPABASE_URL, SUPABASE_ANON_KEY (auto-injected),
// Optional for embeddings: GEMINI_API_KEY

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

async function computeDedupeHash(userId: string, category: string, memoryKey: string | null, content: string): Promise<string> {
  const norm = `${userId}|${category.toLowerCase()}|${(memoryKey || '').toLowerCase()}|${content.toLowerCase().replace(/\s+/g, ' ').trim()}`;
  const data = new TextEncoder().encode(norm);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: CORS_HEADERS });
  }
  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY') || '';
  const authHeader = req.headers.get('Authorization') || '';

  if (!authHeader.startsWith('Bearer ')) {
    return jsonResponse({ error: 'Missing Supabase Authorization Bearer token.' }, 401);
  }

  // User-scoped client enforces PostgreSQL Row Level Security (auth.uid() = user_id)
  const supabase = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false },
  });

  const { data: userData, error: userErr } = await supabase.auth.getUser();
  if (userErr || !userData?.user) {
    return jsonResponse({ error: 'Invalid or expired Supabase user session.' }, 401);
  }
  const userId = userData.user.id;

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return jsonResponse({ error: 'Invalid JSON body.' }, 400);
  }

  const action = typeof body.action === 'string' ? body.action : '';

  try {
    if (action === 'save') {
      const content = typeof body.content === 'string' ? body.content.trim().slice(0, 4000) : '';
      if (!content) return jsonResponse({ error: 'Memory content is required.' }, 400);
      const memoryType =
        body.memoryType === 'short_term' ||
        body.memoryType === 'long_term' ||
        body.memoryType === 'episodic' ||
        body.memoryType === 'working'
          ? body.memoryType
          : 'long_term';
      const category = typeof body.category === 'string' ? body.category.trim().slice(0, 60) : 'general';
      const memoryKey = typeof body.memoryKey === 'string' && body.memoryKey.trim()
        ? body.memoryKey.trim().slice(0, 80)
        : null;
      const importance = Math.min(10, Math.max(1, Number(body.importance) || 5));
      const sourceModality = body.sourceModality === 'voice' || body.sourceModality === 'system'
        ? body.sourceModality
        : 'text';
      const dedupeHash = await computeDedupeHash(userId, category, memoryKey, content);

      const { data, error } = await supabase
        .from('user_memories')
        .upsert(
          {
            user_id: userId,
            memory_type: memoryType,
            category,
            memory_key: memoryKey,
            content,
            importance,
            source_modality: sourceModality,
            source_provider: typeof body.sourceProvider === 'string' ? body.sourceProvider.slice(0, 40) : null,
            source_conversation_id: typeof body.conversationId === 'string' ? body.conversationId.slice(0, 100) : null,
            event_date: typeof body.eventDate === 'string' ? body.eventDate : null,
            dedupe_hash: dedupeHash,
          },
          { onConflict: 'user_id,dedupe_hash' },
        )
        .select()
        .single();

      if (error) return jsonResponse({ error: error.message }, 500);
      return jsonResponse({ memory: data });
    }

    if (action === 'search') {
      const query = typeof body.query === 'string' ? body.query.trim().slice(0, 300) : '';
      const limit = Math.min(30, Math.max(1, Number(body.limit) || 10));
      const filterType = typeof body.memoryType === 'string' ? body.memoryType : null;
      const fromDate = typeof body.fromDate === 'string' ? body.fromDate : null;
      const toDate = typeof body.toDate === 'string' ? body.toDate : null;

      const [memoriesRes, summariesRes, messagesRes] = await Promise.all([
        supabase.rpc('search_user_memories_fts', {
          search_query: query,
          match_count: limit,
          filter_type: filterType,
          from_date: fromDate,
          to_date: toDate,
        }),
        supabase.rpc('search_conversation_summaries_fts', {
          search_query: query,
          match_count: 5,
          from_date: fromDate,
          to_date: toDate,
        }),
        supabase.rpc('search_conversation_messages_fts', {
          search_query: query,
          match_count: 8,
          from_date: fromDate,
          to_date: toDate,
        }),
      ]);

      return jsonResponse({
        memories: memoriesRes.data || [],
        summaries: summariesRes.data || [],
        messages: messagesRes.data || [],
        errors: [memoriesRes.error?.message, summariesRes.error?.message, messagesRes.error?.message].filter(Boolean),
      });
    }

    if (action === 'update') {
      const id = typeof body.id === 'string' ? body.id : '';
      const content = typeof body.content === 'string' ? body.content.trim().slice(0, 4000) : '';
      if (!id || !content) return jsonResponse({ error: 'id and content are required.' }, 400);
      const { data, error } = await supabase
        .from('user_memories')
        .update({
          content,
          ...(typeof body.category === 'string' ? { category: body.category.trim().slice(0, 60) } : {}),
          ...(typeof body.importance === 'number' ? { importance: Math.min(10, Math.max(1, body.importance)) } : {}),
        })
        .eq('id', id)
        .eq('user_id', userId)
        .select()
        .single();
      if (error) return jsonResponse({ error: error.message }, 500);
      return jsonResponse({ memory: data });
    }

    if (action === 'delete') {
      const id = typeof body.id === 'string' ? body.id : '';
      if (!id) return jsonResponse({ error: 'id is required.' }, 400);
      const { error } = await supabase
        .from('user_memories')
        .delete()
        .eq('id', id)
        .eq('user_id', userId);
      if (error) return jsonResponse({ error: error.message }, 500);
      return jsonResponse({ deleted: true, id });
    }

    if (action === 'list_conversations') {
      const limit = Math.min(50, Math.max(1, Number(body.limit) || 20));
      const offset = Math.max(0, Number(body.offset) || 0);
      const { data, error, count } = await supabase
        .from('conversation_history')
        .select('*', { count: 'exact' })
        .eq('user_id', userId)
        .order('updated_at', { ascending: false })
        .range(offset, offset + limit - 1);
      if (error) return jsonResponse({ error: error.message }, 500);
      return jsonResponse({ conversations: data || [], total: count ?? 0, limit, offset });
    }

    return jsonResponse({ error: `Unsupported action: ${action}` }, 400);
  } catch (err) {
    return jsonResponse({ error: err instanceof Error ? err.message : 'Memory operation failed.' }, 500);
  }
});
