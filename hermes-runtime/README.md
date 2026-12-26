# NEXORA AI — External Hermes Agent Runtime Guide (Free-First)

Official Hermes Agent (`NousResearch/hermes-agent`) is a **Python agent runtime**, not a browser JavaScript library.
NEXORA AI connects to it safely from the backend:

```
NEXORA AI Frontend
  → NEXORA Express Backend (/api/hermes/*, /api/multi-agent/*, /api/mcp/*)
    → External Hermes Agent Runtime (OpenAI-compatible /v1/models, /v1/chat/completions)
      → AI Providers & Authorized MCP Tools
    → Existing Supabase Project (Auth + RLS + Postgres)
```

## Free-First Cost Breakdown (₹0 Budget)
- **Hermes Agent software**: Free & open-source (`https://github.com/NousResearch/hermes-agent`).
- **Supabase Database & Auth**: Free tier (existing project reused; check storage/MAU caps in your Supabase dashboard).
- **AI Model Providers**: Gemini free tier (rate-limited), OpenAI/Anthropic are **paid** APIs — do not enable paid keys unless you choose to.
- **Hosting Hermes Runtime**: Run locally on your own computer (`₹0`) with a secure HTTPS tunnel (e.g. Cloudflare Tunnel), or deploy on a free-tier VM (e.g. Oracle Cloud Always Free). Always-on paid cloud hosting costs extra.

## Connecting to NEXORA AI
1. Start the sidecar locally (or on a VM):
   ```bash
   cp .env.example .env   # add your own HERMES_API_KEY and model key
   docker compose up -d
   ```
2. Expose it over HTTPS and set these **server-side secrets** in NEXORA AI (never in frontend `VITE_` vars):
   - `HERMES_RUNTIME_URL=https://your-hermes-host`
   - `HERMES_API_KEY=your-shared-secret`
3. Open **Menu → Control Center → Hermes Connection** and click **Recheck** to confirm real `CONNECTED` status.
