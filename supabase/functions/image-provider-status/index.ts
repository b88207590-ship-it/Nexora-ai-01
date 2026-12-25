// Supabase Edge Function: image-provider-status
// Deploy: supabase functions deploy image-provider-status
// Returns honest provider availability, free-photo discovery status, and observed job counts.

import {
  authenticateRequest,
  getCorsHeaders,
  getEnvSecret,
  jsonResponse,
  sanitizeModelId,
} from '../_shared/imageCore.ts';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: getCorsHeaders(req) });
  if (req.method !== 'GET' && req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405, req);
  }

  const auth = await authenticateRequest(req);
  if ('error' in auth) return auth.error;
  const { userId, admin } = auth;

  const geminiConfigured = Boolean(getEnvSecret('GEMINI_API_KEY'));
  const hfConfigured = Boolean(getEnvSecret('HF_TOKEN'));

  const { data: settingsRows } = await admin
    .from('image_provider_settings')
    .select('provider_name,enabled,priority,model_name,free_first_eligible')
    .order('priority', { ascending: true });

  const since = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const { data: recentUsage } = await admin
    .from('image_provider_usage')
    .select('provider,request_status,http_status,created_at')
    .eq('user_id', userId)
    .gte('created_at', since)
    .order('created_at', { ascending: false })
    .limit(20);

  const dayStart = new Date();
  dayStart.setUTCHours(0, 0, 0, 0);
  const { count: usedToday } = await admin
    .from('image_provider_usage')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId)
    .eq('request_status', 'success')
    .gte('created_at', dayStart.toISOString());

  const { data: jobRows } = await admin
    .from('image_jobs')
    .select('status')
    .eq('user_id', userId)
    .gte('created_at', since);

  const jobCounts = { pending: 0, processing: 0, completed: 0, failed: 0 };
  for (const row of jobRows || []) {
    const s = String(row.status);
    if (s === 'pending' || s === 'processing' || s === 'completed' || s === 'failed') {
      jobCounts[s]++;
    }
  }

  const defaults = [
    { provider_name: 'gemini', enabled: true, priority: 1, model_name: 'gemini-3.1-flash-lite-image', free_first_eligible: true },
    { provider_name: 'huggingface', enabled: true, priority: 2, model_name: 'black-forest-labs/FLUX.1-schnell', free_first_eligible: true },
    { provider_name: 'pollinations', enabled: true, priority: 3, model_name: 'default-free', free_first_eligible: true },
    { provider_name: 'free_photo', enabled: true, priority: 4, model_name: 'openverse-wikimedia', free_first_eligible: true },
  ];

  const rows = settingsRows && settingsRows.length > 0 ? settingsRows : defaults;
  const providers = rows.map((row) => {
    const id = String(row.provider_name);
    const configured =
      id === 'gemini'
        ? geminiConfigured
        : id === 'huggingface'
          ? hfConfigured
          : id === 'pollinations' || id === 'free_photo'
            ? true
            : false;
    const latest = (recentUsage || []).find((u) => u.provider === id);
    let status = 'unknown';
    if (!row.enabled) status = 'disabled';
    else if (!configured) status = 'unconfigured';
    else if (id === 'pollinations' || id === 'free_photo') status = 'ready';
    else if (latest?.request_status === 'quota_exhausted') status = 'quota_exhausted';
    else if (latest?.request_status === 'auth_error') status = 'auth_error';
    else if (latest?.request_status === 'rate_limit') status = 'rate_limit';
    else if (latest?.request_status === 'success') status = 'available';

    return {
      id,
      enabled: Boolean(row.enabled),
      configured,
      priority: Number(row.priority),
      freeFirstEligible: Boolean(row.free_first_eligible),
      model: sanitizeModelId(row.model_name, id === 'gemini' ? 'gemini-3.1-flash-lite-image' : 'default'),
      status,
      quota: {
        source: latest ? 'observed_api_response' : 'unknown',
        remainingRequests: null,
        limitRequests: null,
      },
      lastObservedAt: latest?.created_at || null,
    };
  });

  return jsonResponse(
    {
      providers,
      backgroundRemovalAvailable: hfConfigured,
      freePhotoDiscoveryAvailable: true,
      usageToday: typeof usedToday === 'number' ? usedToday : 0,
      jobsLastHour: jobCounts,
      checkedAt: new Date().toISOString(),
    },
    200,
    req,
  );
});
