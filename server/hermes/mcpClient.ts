import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import {
  isSupabaseMemoryConfigured,
  resolveSupabaseBaseUrl,
} from '../memory/supabaseMemoryStore.ts';

export type McpConnectionState =
  | 'CONNECTED'
  | 'DISCONNECTED'
  | 'FAILED'
  | 'NEEDS CONFIGURATION';

export type McpToolPermission = 'allow' | 'ask_approval' | 'deny';

export interface McpDiscoveredTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  permission: McpToolPermission;
}

export interface McpServerRecord {
  id: string;
  ownerKey: string;
  name: string;
  endpointUrl: string;
  /** Env var NAME only (e.g. MCP_GITHUB_TOKEN). Secret value is NEVER stored in DB or sent to frontend. */
  secretEnvName: string | null;
  status: McpConnectionState;
  protocolVersion: string | null;
  serverInfoName: string | null;
  lastError: string | null;
  lastCheckedAt: string | null;
  latencyMs: number | null;
  tools: McpDiscoveredTool[];
  createdAt: string;
  updatedAt: string;
}

export interface McpExecutionRecord {
  id: string;
  ownerKey: string;
  serverId: string;
  serverName: string;
  toolName: string;
  status: 'COMPLETED' | 'FAILED' | 'DENIED';
  durationMs: number;
  summary: string;
  error: string | null;
  createdAt: string;
}

interface McpStoreSnapshot {
  servers: McpServerRecord[];
  executions: McpExecutionRecord[];
}

const MUTATING_TOOL_HINT = /(delete|drop|truncate|remove|destroy|write|update|insert|send|email|post|pay|purchase|transfer|exec|shell|bash|run_command|sql|chmod|unlink)/i;

function getSupabaseServerKey(): string {
  return (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || '').trim();
}

function isPrivateOrBlockedIp(ip: string): boolean {
  const version = net.isIP(ip);
  if (version === 4) {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (version === 6) {
    const lower = ip.toLowerCase();
    if (lower === '::1' || lower === '::' || lower.startsWith('fe80:') || lower.startsWith('fc') || lower.startsWith('fd')) {
      return true;
    }
    if (lower.startsWith('::ffff:')) {
      return isPrivateOrBlockedIp(lower.slice(7));
    }
    return false;
  }
  return true;
}

export function validateMcpEndpointUrl(rawUrl: string): {
  valid: boolean;
  normalized: string;
  error?: string;
} {
  const trimmed = rawUrl.trim();
  if (!trimmed) return { valid: false, normalized: '', error: 'Endpoint URL is required.' };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, normalized: '', error: 'Invalid URL format.' };
  }
  if (parsed.protocol !== 'https:') {
    return { valid: false, normalized: '', error: 'MCP endpoints must use https:// for secure transport.' };
  }
  if (parsed.username || parsed.password) {
    return { valid: false, normalized: '', error: 'Do not embed credentials inside the URL.' };
  }
  const host = parsed.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.local') || host === 'metadata.google.internal') {
    return { valid: false, normalized: '', error: 'Local or private MCP hosts are blocked.' };
  }
  if (net.isIP(host) && isPrivateOrBlockedIp(host)) {
    return { valid: false, normalized: '', error: 'Private or loopback IP addresses are blocked.' };
  }
  return { valid: true, normalized: parsed.toString() };
}

export async function assertSafePublicHost(endpointUrl: string): Promise<void> {
  const check = validateMcpEndpointUrl(endpointUrl);
  if (!check.valid) throw new Error(check.error || 'Unsafe MCP endpoint.');
  const host = new URL(check.normalized).hostname;
  if (net.isIP(host)) {
    if (isPrivateOrBlockedIp(host)) throw new Error('Private IP address is blocked.');
    return;
  }
  const records = await dns.lookup(host, { all: true });
  if (!records.length) throw new Error('Could not resolve MCP host.');
  if (records.some((r) => isPrivateOrBlockedIp(r.address))) {
    throw new Error('MCP host resolved to a blocked private or loopback address.');
  }
}

export function classifyDefaultToolPermission(toolName: string, description = ''): McpToolPermission {
  if (MUTATING_TOOL_HINT.test(toolName) || MUTATING_TOOL_HINT.test(description)) {
    return 'ask_approval';
  }
  return 'allow';
}

export function sanitizeSecretEnvName(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const cleaned = raw.trim().toUpperCase();
  if (!cleaned) return null;
  if (!/^MCP_[A-Z0-9_]{2,60}$/.test(cleaned)) {
    throw new Error('Optional credential variable name must start with MCP_ (e.g. MCP_TOOLS_TOKEN).');
  }
  return cleaned;
}

function resolveSafeStorePath(baseDir: string, fileName: string): string {
  const resolvedBase = path.resolve(baseDir);
  const target = path.resolve(resolvedBase, fileName);
  if (!target.startsWith(resolvedBase + path.sep)) {
    throw new Error('Invalid MCP store path.');
  }
  return target;
}

interface JsonRpcResponse {
  result?: Record<string, unknown>;
  error?: { code?: number; message?: string };
}

async function sendMcpJsonRpc(
  endpointUrl: string,
  method: string,
  params: Record<string, unknown>,
  secretEnvName: string | null,
  sessionId?: string | null,
): Promise<{ json: JsonRpcResponse; sessionId: string | null }> {
  await assertSafePublicHost(endpointUrl);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  };
  if (sessionId) headers['mcp-session-id'] = sessionId;
  if (secretEnvName) {
    const envVal = (process.env[secretEnvName] || '').trim();
    if (!envVal) {
      throw new Error(`Server secret "${secretEnvName}" is not configured yet.`);
    }
    headers.Authorization = `Bearer ${envVal}`;
  }

  const res = await fetch(endpointUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: crypto.randomUUID(),
      method,
      params,
    }),
    redirect: 'manual',
    signal: AbortSignal.timeout(10_000),
  });

  if (res.status >= 300 && res.status < 400) {
    throw new Error('MCP endpoint attempted a redirect, which is blocked for security.');
  }
  if (!res.ok) {
    throw new Error(`MCP server returned HTTP ${res.status}.`);
  }

  const newSessionId = res.headers.get('mcp-session-id') || sessionId || null;
  const contentType = res.headers.get('content-type') || '';
  const text = await res.text();

  let json: JsonRpcResponse = {};
  if (contentType.includes('text/event-stream')) {
    const dataLine = text
      .split(/\r?\n/)
      .find((line) => line.startsWith('data:'));
    if (dataLine) {
      json = JSON.parse(dataLine.slice(5).trim()) as JsonRpcResponse;
    }
  } else if (text.trim()) {
    json = JSON.parse(text) as JsonRpcResponse;
  }

  if (json.error) {
    throw new Error(json.error.message || `MCP JSON-RPC error (${json.error.code ?? -1})`);
  }
  return { json, sessionId: newSessionId };
}

export class McpIntegrationEngine {
  private readonly dirPath: string;
  private readonly filePath: string;
  private readonly servers = new Map<string, McpServerRecord>();
  private executions: McpExecutionRecord[] = [];
  private readonly rpcClient: typeof sendMcpJsonRpc;

  constructor(options?: {
    baseDir?: string;
    fileName?: string;
    rpcClient?: typeof sendMcpJsonRpc;
  }) {
    this.dirPath = path.resolve(options?.baseDir || path.resolve(process.cwd(), '.nexora_data'));
    this.filePath = resolveSafeStorePath(this.dirPath, options?.fileName || 'mcp_store.json');
    this.rpcClient = options?.rpcClient || sendMcpJsonRpc;
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = fs.readFileSync(this.filePath, 'utf8');
      if (!raw.trim()) return;
      const parsed = JSON.parse(raw) as Partial<McpStoreSnapshot>;
      for (const s of parsed.servers || []) {
        if (s?.id && s?.ownerKey) this.servers.set(s.id, s);
      }
      this.executions = Array.isArray(parsed.executions) ? parsed.executions.slice(0, 200) : [];
    } catch {
      // Ignore corrupt store and start clean
    }
  }

  private flushToDisk(): void {
    fs.mkdirSync(this.dirPath, { recursive: true });
    const snapshot: McpStoreSnapshot = {
      servers: [...this.servers.values()],
      executions: this.executions.slice(0, 200),
    };
    const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(snapshot, null, 2), 'utf8');
    fs.renameSync(tmp, this.filePath);
  }

  private async syncServerBestEffort(server: McpServerRecord): Promise<void> {
    if (!server.ownerKey.startsWith('user:') || !isSupabaseMemoryConfigured()) return;
    const srvKey = getSupabaseServerKey();
    const baseUrl = resolveSupabaseBaseUrl();
    if (!srvKey || !baseUrl) return;
    try {
      await fetch(`${baseUrl}/rest/v1/mcp_servers`, {
        method: 'POST',
        headers: {
          apikey: srvKey,
          Authorization: `Bearer ${srvKey}`,
          'Content-Type': 'application/json',
          Prefer: 'resolution=merge-duplicates,return=minimal',
        },
        body: JSON.stringify({
          id: server.id,
          user_id: server.ownerKey.slice(5),
          name: server.name,
          endpoint_url: server.endpointUrl,
          secret_env_name: server.secretEnvName,
          status: server.status,
          protocol_version: server.protocolVersion,
          server_info_name: server.serverInfoName,
          last_error: server.lastError,
          last_checked_at: server.lastCheckedAt,
          updated_at: server.updatedAt,
        }),
        signal: AbortSignal.timeout(3_500),
      });
    } catch {
      // Non-fatal while migration is pending
    }
  }

  listServers(ownerKey: string): McpServerRecord[] {
    return [...this.servers.values()]
      .filter((s) => s.ownerKey === ownerKey)
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
      .map((s) => structuredClone(s));
  }

  listExecutions(ownerKey: string, limit = 40): McpExecutionRecord[] {
    return this.executions
      .filter((e) => e.ownerKey === ownerKey)
      .slice(0, limit)
      .map((e) => structuredClone(e));
  }

  addServer(
    ownerKey: string,
    input: { name: string; endpointUrl: string; secretEnvName?: string | null },
  ): McpServerRecord {
    const name = input.name.trim().slice(0, 80);
    if (!name) throw new Error('MCP server name is required.');
    const check = validateMcpEndpointUrl(input.endpointUrl);
    if (!check.valid) throw new Error(check.error || 'Invalid MCP URL.');
    const secretEnvName = sanitizeSecretEnvName(input.secretEnvName);
    const now = new Date().toISOString();

    const rec: McpServerRecord = {
      id: crypto.randomUUID(),
      ownerKey,
      name,
      endpointUrl: check.normalized,
      secretEnvName,
      status: secretEnvName && !process.env[secretEnvName] ? 'NEEDS CONFIGURATION' : 'DISCONNECTED',
      protocolVersion: null,
      serverInfoName: null,
      lastError:
        secretEnvName && !process.env[secretEnvName]
          ? `Set ${secretEnvName} in server environment secrets before connecting.`
          : null,
      lastCheckedAt: null,
      latencyMs: null,
      tools: [],
      createdAt: now,
      updatedAt: now,
    };
    this.servers.set(rec.id, rec);
    this.flushToDisk();
    void this.syncServerBestEffort(rec);
    return structuredClone(rec);
  }

  removeServer(ownerKey: string, serverId: string): boolean {
    const rec = this.servers.get(serverId);
    if (!rec || rec.ownerKey !== ownerKey) return false;
    this.servers.delete(serverId);
    this.flushToDisk();
    return true;
  }

  setToolPermission(
    ownerKey: string,
    serverId: string,
    toolName: string,
    permission: McpToolPermission,
  ): McpServerRecord | null {
    const rec = this.servers.get(serverId);
    if (!rec || rec.ownerKey !== ownerKey) return null;
    const tool = rec.tools.find((t) => t.name === toolName);
    if (!tool) return null;
    tool.permission = permission;
    rec.updatedAt = new Date().toISOString();
    this.flushToDisk();
    return structuredClone(rec);
  }

  async discoverTools(ownerKey: string, serverId: string): Promise<McpServerRecord | null> {
    const rec = this.servers.get(serverId);
    if (!rec || rec.ownerKey !== ownerKey) return null;

    if (rec.secretEnvName && !process.env[rec.secretEnvName]?.trim()) {
      rec.status = 'NEEDS CONFIGURATION';
      rec.lastError = `Server secret "${rec.secretEnvName}" is missing.`;
      rec.lastCheckedAt = new Date().toISOString();
      rec.updatedAt = rec.lastCheckedAt;
      this.flushToDisk();
      return structuredClone(rec);
    }

    const started = Date.now();
    try {
      const init = await this.rpcClient(
        rec.endpointUrl,
        'initialize',
        {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'nexora-ai-backend', version: '1.0.0' },
        },
        rec.secretEnvName,
        null,
      );
      const list = await this.rpcClient(
        rec.endpointUrl,
        'tools/list',
        {},
        rec.secretEnvName,
        init.sessionId,
      );

      const serverInfo = init.json.result?.serverInfo as { name?: string } | undefined;
      const protocolVersion =
        typeof init.json.result?.protocolVersion === 'string'
          ? init.json.result.protocolVersion
          : null;
      const rawTools = Array.isArray(list.json.result?.tools)
        ? (list.json.result?.tools as Array<Record<string, unknown>>)
        : [];

      const priorPerms = new Map(rec.tools.map((t) => [t.name, t.permission]));
      rec.tools = rawTools
        .map((t): McpDiscoveredTool | null => {
          const toolName = typeof t.name === 'string' ? t.name.trim().slice(0, 120) : '';
          if (!toolName) return null;
          const description = typeof t.description === 'string' ? t.description.slice(0, 500) : '';
          const inputSchema =
            t.inputSchema && typeof t.inputSchema === 'object'
              ? (t.inputSchema as Record<string, unknown>)
              : { type: 'object', properties: {} };
          return {
            name: toolName,
            description,
            inputSchema,
            permission:
              priorPerms.get(toolName) || classifyDefaultToolPermission(toolName, description),
          };
        })
        .filter((x): x is McpDiscoveredTool => Boolean(x))
        .slice(0, 80);

      rec.status = 'CONNECTED';
      rec.protocolVersion = protocolVersion;
      rec.serverInfoName = serverInfo?.name || rec.name;
      rec.lastError = null;
      rec.latencyMs = Date.now() - started;
    } catch (err) {
      rec.status = 'DISCONNECTED';
      rec.latencyMs = Date.now() - started;
      rec.lastError = err instanceof Error ? err.message.slice(0, 260) : 'Connection failed.';
    }

    rec.lastCheckedAt = new Date().toISOString();
    rec.updatedAt = rec.lastCheckedAt;
    this.flushToDisk();
    void this.syncServerBestEffort(rec);
    return structuredClone(rec);
  }

  async executeTool(
    ownerKey: string,
    input: {
      serverId: string;
      toolName: string;
      args: Record<string, unknown>;
      approvedByUser?: boolean;
    },
  ): Promise<{ ok: boolean; status: number; execution?: McpExecutionRecord; result?: unknown; error?: string }> {
    const rec = this.servers.get(input.serverId);
    if (!rec || rec.ownerKey !== ownerKey) {
      return { ok: false, status: 404, error: 'MCP server not found.' };
    }
    const tool = rec.tools.find((t) => t.name === input.toolName);
    if (!tool) {
      return { ok: false, status: 404, error: 'Tool not discovered on this MCP server. Run discovery first.' };
    }
    if (tool.permission === 'deny') {
      const execRec: McpExecutionRecord = {
        id: crypto.randomUUID(),
        ownerKey,
        serverId: rec.id,
        serverName: rec.name,
        toolName: tool.name,
        status: 'DENIED',
        durationMs: 0,
        summary: 'Blocked by tool permission policy (deny).',
        error: 'Tool execution denied by permission setting.',
        createdAt: new Date().toISOString(),
      };
      this.executions.unshift(execRec);
      this.flushToDisk();
      return { ok: false, status: 403, execution: execRec, error: execRec.error || 'Denied.' };
    }
    if (tool.permission === 'ask_approval' && !input.approvedByUser) {
      return {
        ok: false,
        status: 409,
        error: `Explicit user approval is required before executing "${tool.name}".`,
      };
    }

    const started = Date.now();
    try {
      const init = await this.rpcClient(
        rec.endpointUrl,
        'initialize',
        {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'nexora-ai-backend', version: '1.0.0' },
        },
        rec.secretEnvName,
        null,
      );
      const call = await this.rpcClient(
        rec.endpointUrl,
        'tools/call',
        { name: tool.name, arguments: input.args || {} },
        rec.secretEnvName,
        init.sessionId,
      );
      const durationMs = Date.now() - started;
      const summary = JSON.stringify(call.json.result || {}).slice(0, 400);
      const execRec: McpExecutionRecord = {
        id: crypto.randomUUID(),
        ownerKey,
        serverId: rec.id,
        serverName: rec.name,
        toolName: tool.name,
        status: 'COMPLETED',
        durationMs,
        summary: summary || 'Tool executed successfully.',
        error: null,
        createdAt: new Date().toISOString(),
      };
      this.executions.unshift(execRec);
      this.executions = this.executions.slice(0, 200);
      this.flushToDisk();
      return { ok: true, status: 200, execution: execRec, result: call.json.result };
    } catch (err) {
      const durationMs = Date.now() - started;
      const errorText = err instanceof Error ? err.message.slice(0, 300) : 'MCP tool execution failed.';
      const execRec: McpExecutionRecord = {
        id: crypto.randomUUID(),
        ownerKey,
        serverId: rec.id,
        serverName: rec.name,
        toolName: tool.name,
        status: 'FAILED',
        durationMs,
        summary: `Execution failed after ${durationMs}ms.`,
        error: errorText,
        createdAt: new Date().toISOString(),
      };
      this.executions.unshift(execRec);
      this.executions = this.executions.slice(0, 200);
      this.flushToDisk();
      return { ok: false, status: 502, execution: execRec, error: errorText };
    }
  }
}
