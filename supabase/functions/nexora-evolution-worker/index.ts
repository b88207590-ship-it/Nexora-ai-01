// Supabase Edge Function: nexora-evolution-worker
// Deploy to existing Supabase project (jhvjozhlbglduqwvfpbv):
//   supabase functions deploy nexora-evolution-worker
//
// Required Edge Function Secrets (auto-injected by Supabase):
//   SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY
// Recommended Secrets (set via `supabase secrets set`):
//   EVOLUTION_CRON_SECRET=<strong random token>
//   NEXORA_ADMIN_EMAIL=b88207590@gmail.com
// Optional for AI synthesis of fetched public documentation:
//   GEMINI_API_KEY=<server-side Gemini API key>

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const MAX_FETCH_BYTES = 64 * 1024;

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

async function sha256Hex(input: string): Promise<string> {
  const bytes = await sha256Bytes(input);
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function constantTimeEqual(a: string, b: string): Promise<boolean> {
  if (!a || !b) return false;
  const ha = await sha256Bytes(a);
  const hb = await sha256Bytes(b);
  let diff = ha.length ^ hb.length;
  for (let i = 0; i < ha.length; i++) diff |= ha[i] ^ hb[i];
  return diff === 0;
}

function validateHttpsPublicUrl(raw: string): { ok: boolean; url?: string; reason?: string } {
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'https:') return { ok: false, reason: 'HTTPS required.' };
    if (u.username || u.password) return { ok: false, reason: 'URL credentials blocked.' };
    if (u.port && u.port !== '443') return { ok: false, reason: 'Non-443 port blocked.' };
    const h = u.hostname.toLowerCase();
    if (
      !h ||
      h === 'localhost' ||
      h.endsWith('.local') ||
      h.endsWith('.internal') ||
      /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h) ||
      h === '::1' ||
      h.startsWith('[fc') ||
      h.startsWith('[fd')
    ) {
      return { ok: false, reason: 'Private or loopback host blocked.' };
    }
    return { ok: true, url: u.toString() };
  } catch {
    return { ok: false, reason: 'Malformed URL.' };
  }
}

function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 3200);
}

function extractTitle(html: string): string | null {
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  return m ? stripHtml(m[1]).slice(0, 180) || null : null;
}

async function synthesizeWithGemini(sourceName: string, title: string, url: string, excerpt: string): Promise<string | null> {
  const apiKey = (Deno.env.get('GEMINI_API_KEY') || '').trim();
  if (!apiKey) return null;
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                {
                  text: `Summarize only factual details from this official public excerpt in 2-4 crisp bullet points (max 110 words). Do not invent facts or URLs.\nSource: ${sourceName}\nTitle: ${title}\nURL: ${url}\n\nExcerpt:\n${excerpt.slice(0, 2200)}`,
                },
              ],
            },
          ],
        }),
        signal: AbortSignal.timeout(10000),
      },
    );
    if (!res.ok) return null;
    const json = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const txt = json.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
    return txt && txt.length >= 20 ? txt.slice(0, 1400) : null;
  } catch {
    return null;
  }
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
    return jsonResponse({ error: 'Missing Supabase server secrets.' }, 500);
  }

  const authHeader = req.headers.get('Authorization') || '';
  const bearer = /^Bearer\s+(.+)$/i.exec(authHeader)?.[1]?.trim() || '';
  if (!bearer) {
    return jsonResponse({ error: 'Missing Bearer authorization.' }, 401);
  }

  let actor: 'edge_worker' | 'owner' = 'edge_worker';
  let actorEmail: string | null = null;
  const isCron = cronSecret ? await constantTimeEqual(bearer, cronSecret) : false;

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
    const { data: cfg } = await admin
      .from('nexora_evolution_config')
      .select('*')
      .eq('id', 'default')
      .maybeSingle();

    if (!cfg || (!cfg.scheduler_enabled && !cfg.learning_enabled && !cfg.radar_enabled && actor !== 'owner')) {
      return jsonResponse({ ran: false, reason: 'Evolution scheduler is paused by owner.' });
    }

    // Check daily quota from nexora_learning_history
    const todayStart = new Date();
    todayStart.setUTCHours(0, 0, 0, 0);
    const { count: todayCount } = await admin
      .from('nexora_learning_history')
      .select('id', { count: 'exact', head: true })
      .gte('created_at', todayStart.toISOString());

    const limit = Number(cfg.daily_job_limit || 12);
    if ((todayCount || 0) >= limit) {
      return jsonResponse({ ran: false, reason: `Daily quota reached (${todayCount}/${limit}).` });
    }

    // Enqueue one due enabled source if no queued jobs exist
    const { data: existingDue } = await admin
      .from('nexora_background_jobs')
      .select('*')
      .eq('status', 'queued')
      .lte('scheduled_for', new Date().toISOString())
      .order('priority', { ascending: true })
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle();

    let job = existingDue;
    if (!job) {
      const { data: sources } = await admin
        .from('nexora_learning_sources')
        .select('*')
        .eq('enabled', true)
        .order('last_checked_at', { ascending: true, nullsFirst: true })
        .limit(1);

      const src = sources?.[0];
      if (!src) {
        return jsonResponse({ ran: false, reason: 'No enabled trusted sources found.' });
      }
      const dedupeKey = `edge:${src.id}:${new Date().toISOString().slice(0, 10)}`;
      const mappedJobDomain = src.domain === 'security' ? 'coding' : src.domain;
      const { data: inserted } = await admin
        .from('nexora_background_jobs')
        .insert({
          job_type: src.domain === 'tech_radar' ? 'ai_radar' : 'source_research',
          domain: mappedJobDomain,
          payload: { sourceId: src.id, url: src.url },
          dedupe_key: dedupeKey,
          priority: 2,
          status: 'queued',
          created_by: actor,
        })
        .select()
        .maybeSingle();
      job = inserted;
    }

    if (!job) {
      return jsonResponse({ ran: false, reason: 'No new job due today.' });
    }

    const t0 = Date.now();
    await admin
      .from('nexora_background_jobs')
      .update({
        status: 'running',
        attempt_count: (job.attempt_count || 0) + 1,
        started_at: new Date().toISOString(),
        locked_at: new Date().toISOString(),
      })
      .eq('id', job.id);

    const sourceUrl = String((job.payload as Record<string, unknown>)?.url || '');
    const sourceId = String((job.payload as Record<string, unknown>)?.sourceId || '');
    const urlCheck = validateHttpsPublicUrl(sourceUrl);
    if (!urlCheck.ok || !urlCheck.url) {
      await admin
        .from('nexora_background_jobs')
        .update({ status: 'failed', last_error: urlCheck.reason, finished_at: new Date().toISOString(), locked_at: null })
        .eq('id', job.id);
      return jsonResponse({ ran: false, reason: urlCheck.reason || 'Blocked URL.' }, 400);
    }

    const fetchRes = await fetch(urlCheck.url, {
      method: 'GET',
      redirect: 'manual',
      headers: { 'User-Agent': 'NEXORA-Evolution-Edge/1.0' },
      signal: AbortSignal.timeout(8000),
    });

    if (!fetchRes.ok) {
      const nextAttempt = (job.attempt_count || 0) + 1;
      const retry = nextAttempt < (job.max_attempts || 3);
      await admin
        .from('nexora_background_jobs')
        .update({
          status: retry ? 'queued' : 'failed',
          last_error: `HTTP ${fetchRes.status}`,
          scheduled_for: retry ? new Date(Date.now() + 15 * 60 * 1000).toISOString() : job.scheduled_for,
          locked_at: null,
          finished_at: retry ? null : new Date().toISOString(),
        })
        .eq('id', job.id);
      return jsonResponse({ ran: false, reason: `Source returned HTTP ${fetchRes.status}` });
    }

    const rawText = (await fetchRes.text()).slice(0, MAX_FETCH_BYTES);
    const title = extractTitle(rawText) || job.domain;
    const plain = stripHtml(rawText);
    const contentHash = await sha256Hex(`${title}::${plain.slice(0, 2000)}`);

    let status: 'completed' | 'unchanged' = 'completed';
    let summary = '';

    const { data: srcRow } = sourceId
      ? await admin.from('nexora_learning_sources').select('name,last_content_hash').eq('id', sourceId).maybeSingle()
      : { data: null };

    if (srcRow && srcRow.last_content_hash === contentHash) {
      status = 'unchanged';
      summary = `No changes detected at ${srcRow.name}.`;
      await admin
        .from('nexora_learning_sources')
        .update({ last_checked_at: new Date().toISOString(), last_status: 'unchanged', last_error: null })
        .eq('id', sourceId);
    } else {
      const aiSummary = await synthesizeWithGemini(srcRow?.name || job.domain, title, urlCheck.url, plain);
      summary = aiSummary || plain.slice(0, 500);
      await admin.from('nexora_ai_updates').upsert(
        {
          domain: job.domain,
          provider_name: srcRow?.name || job.domain,
          title,
          summary,
          source_url: urlCheck.url,
          content_hash: contentHash,
          verification_status: aiSummary ? 'partially_verified' : 'uncertain',
          confidence_score: aiSummary ? 0.68 : 0.42,
        },
        { onConflict: 'content_hash' },
      );
      if (sourceId) {
        await admin
          .from('nexora_learning_sources')
          .update({
            last_checked_at: new Date().toISOString(),
            last_status: 'ok',
            last_content_hash: contentHash,
            last_error: null,
          })
          .eq('id', sourceId);
      }
    }

    const finishedIso = new Date().toISOString();
    await admin
      .from('nexora_background_jobs')
      .update({ status: 'completed', result_summary: summary.slice(0, 500), finished_at: finishedIso, locked_at: null, last_error: null })
      .eq('id', job.id);

    await admin.from('nexora_learning_history').insert({
      job_id: job.id,
      domain: job.domain,
      title,
      summary: summary.slice(0, 900),
      source_url: urlCheck.url,
      verification_status: status === 'unchanged' ? 'verified' : 'partially_verified',
      confidence_score: status === 'unchanged' ? 0.85 : 0.62,
      status,
      duration_ms: Date.now() - t0,
    });

    await admin.from('nexora_audit_logs').insert({
      actor,
      actor_email: actorEmail,
      action: `edge_job_${status}`,
      resource_type: 'nexora_background_jobs',
      resource_id: job.id,
      outcome: 'ok',
      detail: `${title}: ${summary.slice(0, 220)}`,
    });

    return jsonResponse({ ran: true, status, jobId: job.id, summary });
  } catch (err) {
    return jsonResponse({ error: err instanceof Error ? err.message : 'Worker error.' }, 500);
  }
});
