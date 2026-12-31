import { useEffect, useState, type FormEvent } from 'react';
import type { User } from 'firebase/auth';
import {
  Brain,
  Calendar,
  CheckSquare,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Mail,
  Plug,
  RefreshCw,
  Trash2,
  Unplug,
  Users,
} from 'lucide-react';
import {
  type ConfirmDialogState,
  type McpProbeState,
  type McpServerConfig,
  type ResponseStyle,
  type UserPreferences,
  type WorkspacePluginId,
  type WorkspacePluginView,
} from '../types';
import { validateMcpUrl } from '../utils/chatUtils';
import { AdaptiveToneCard } from './AdaptiveToneCard';
import { LearningBrainDashboard } from './LearningBrainDashboard';
import { ProviderSettingsPanel } from './ProviderSettingsPanel';
import { PWAInstallButton } from './PWAInstallButton';
import { SkySettingsSection } from './SkySettingsSection';
import { learningFetch } from '../lib/learningClient';

const PLUGIN_ICONS: Record<WorkspacePluginId, typeof Mail> = {
  gmail: Mail,
  calendar: Calendar,
  drive: FolderOpen,
  docs: FileText,
  sheets: FileSpreadsheet,
  tasks: CheckSquare,
  contacts: Users,
};

interface PluginsPanelProps {
  plugins: WorkspacePluginView[];
  connectingAll: boolean;
  onConnectPlugin: (id: WorkspacePluginId) => void;
  onDisconnectPlugin: (id: WorkspacePluginId) => void;
  onRefreshPlugin: (id: WorkspacePluginId) => void;
  onConnectAll: () => void;
}

export function PluginsPanel({
  plugins,
  connectingAll,
  onConnectPlugin,
  onDisconnectPlugin,
  onRefreshPlugin,
  onConnectAll,
}: PluginsPanelProps) {
  const connectedPlugins = plugins.filter((p) => p.connected);
  const anyBusy = connectingAll || plugins.some((p) => p.busy);
  const allConnected = connectedPlugins.length === plugins.length;

  return (
    <div className="space-y-6">
      <div>
        <h3 className="text-xs font-semibold tracking-wide text-[#D28B96]">
          Connected Plugins ({connectedPlugins.length})
        </h3>
        {connectedPlugins.length === 0 ? (
          <p className="mt-2.5 text-sm leading-relaxed text-[#F1DDE0]/75">
            No plugins are connected yet. Authorize a service below to connect it securely with your permission.
          </p>
        ) : (
          <div className="mt-3 space-y-3">
            {connectedPlugins.map((plugin) => {
              const Icon = PLUGIN_ICONS[plugin.id];
              return (
                <div key={plugin.id} className="nexora-glass-card rounded-2xl p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Icon className="h-4 w-4 text-[#D28B96] shrink-0" />
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-[#F1DDE0] truncate">{plugin.name}</p>
                        <p className="text-xs text-[#D28B96]">{plugin.connectedLabel}</p>
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => onRefreshPlugin(plugin.id)}
                        disabled={plugin.busy}
                        aria-label={`Refresh ${plugin.name}`}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-full text-[#D28B96] hover:bg-[#702B40]/55 hover:text-[#F1DDE0] transition-colors"
                      >
                        <RefreshCw className={`h-3.5 w-3.5 ${plugin.busy ? 'animate-spin' : ''}`} />
                      </button>
                      <button
                        type="button"
                        onClick={() => onDisconnectPlugin(plugin.id)}
                        aria-label={`Disconnect ${plugin.name}`}
                        className="inline-flex h-8 items-center gap-1 rounded-full px-2 text-xs text-[#D28B96] hover:bg-[#702B40]/55 hover:text-[#F1DDE0] transition-colors"
                      >
                        <Unplug className="h-3.5 w-3.5" />
                        <span>Disconnect</span>
                      </button>
                    </div>
                  </div>
                  {plugin.error && <p className="mt-2.5 text-xs text-[#D28B96]">{plugin.error}</p>}
                  {!plugin.error && plugin.items.length > 0 && (
                    <div className="mt-3 space-y-2 border-t border-[#D28B96]/20 pt-2.5">
                      {plugin.items.slice(0, 3).map((item) => (
                        <div key={item.id} className="text-xs">
                          <p className="truncate font-medium text-[#F1DDE0]">{item.primary}</p>
                          {item.secondary && (
                            <p className="truncate text-[#D28B96]/85">{item.secondary}</p>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                  {!plugin.error && !plugin.busy && plugin.items.length === 0 && (
                    <p className="mt-2.5 text-xs text-[#D28B96]/85">{plugin.emptyText}</p>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="border-t border-[#D28B96]/20 pt-5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-semibold tracking-wide text-[#D28B96]">Discover Plugins</h3>
          {!allConnected && (
            <button
              type="button"
              onClick={onConnectAll}
              disabled={anyBusy}
              className="text-xs font-semibold text-[#D28B96] hover:text-[#F1DDE0] disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              {connectingAll ? 'Connecting…' : 'Connect all'}
            </button>
          )}
        </div>

        <div className="mt-3 divide-y divide-[#D28B96]/15">
          {plugins.map((plugin) => {
            const Icon = PLUGIN_ICONS[plugin.id];
            return (
              <div key={plugin.id} className="flex items-center justify-between gap-3 py-3">
                <div className="flex items-start gap-2.5 min-w-0">
                  <Icon className="mt-0.5 h-4 w-4 text-[#D28B96] shrink-0" />
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-[#F1DDE0]">{plugin.name}</p>
                    <p className="text-xs text-[#D28B96]/85">
                      {plugin.connected ? 'Connected' : `Not connected · ${plugin.description}`}
                    </p>
                    {!plugin.connected && plugin.error && (
                      <p className="mt-1 text-xs text-[#D28B96]">{plugin.error}</p>
                    )}
                  </div>
                </div>
                {plugin.connected ? (
                  <span className="text-xs font-semibold text-[#D28B96] shrink-0">Active</span>
                ) : (
                  <button
                    type="button"
                    onClick={() => onConnectPlugin(plugin.id)}
                    disabled={plugin.busy || connectingAll}
                    className="nexora-accent-button min-h-[34px] shrink-0 rounded-full px-3.5 text-xs font-semibold disabled:opacity-60 transition-all whitespace-nowrap"
                  >
                    {plugin.busy ? 'Connecting…' : 'Connect'}
                  </button>
                )}
              </div>
            );
          })}
        </div>

        <p className="mt-4 text-xs leading-relaxed text-[#D28B96]/80">
          Connections use secure authorization in memory only. NEXORA AI never asks for passwords or saves access tokens to browser storage.
        </p>
      </div>
    </div>
  );
}

interface McpPanelProps {
  servers: McpServerConfig[];
  probeStates: Record<string, McpProbeState>;
  onAddServer: (name: string, url: string) => Promise<void>;
  onCheckServer: (server: McpServerConfig) => Promise<void>;
  onRemoveServer: (server: McpServerConfig) => void;
}

export function McpPanel({
  servers,
  probeStates,
  onAddServer,
  onCheckServer,
  onRemoveServer,
}: McpPanelProps) {
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const trimmedName = name.trim();
    if (!trimmedName) {
      setFormError('Enter a name for this MCP server.');
      return;
    }
    const validation = validateMcpUrl(url);
    if (!validation.valid) {
      setFormError(validation.error || 'Enter a valid MCP server URL.');
      return;
    }
    setSaving(true);
    try {
      await onAddServer(trimmedName.slice(0, 80), validation.normalized);
      setName('');
      setUrl('');
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to save MCP server.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3">
        <h3 className="text-xs font-semibold tracking-wide text-[#D28B96]">Add MCP Server</h3>
        <div className="space-y-1.5">
          <label className="block text-xs text-[#D28B96]" htmlFor="mcp-server-name">
            Server name
          </label>
          <input
            id="mcp-server-name"
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Workspace Tools"
            maxLength={80}
            className="nexora-input w-full rounded-2xl px-3.5 py-2.5 text-sm"
          />
        </div>
        <div className="space-y-1.5">
          <label className="block text-xs text-[#D28B96]" htmlFor="mcp-server-url">
            Endpoint URL
          </label>
          <input
            id="mcp-server-url"
            type="url"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://mcp.example.com/endpoint"
            maxLength={512}
            className="nexora-input w-full rounded-2xl px-3.5 py-2.5 text-sm"
          />
        </div>
        {formError && <p className="text-xs text-[#D28B96]">{formError}</p>}
        <button
          type="submit"
          disabled={saving}
          className="nexora-accent-button min-h-[42px] w-full rounded-full text-sm font-semibold disabled:opacity-60 transition-all"
        >
          {saving ? 'Adding…' : 'Add connection'}
        </button>
      </form>

      <div className="border-t border-[#D28B96]/20 pt-5">
        <h3 className="text-xs font-semibold tracking-wide text-[#D28B96]">
          Server Connections ({servers.length})
        </h3>
        {servers.length === 0 ? (
          <p className="mt-2.5 text-sm leading-relaxed text-[#F1DDE0]/75">
            No MCP servers configured. Add a server URL above to verify reachability and manage connections.
          </p>
        ) : (
          <div className="mt-3 space-y-2.5">
            {servers.map((server) => {
              const probe = probeStates[server.id] || { status: 'unchecked' };
              const statusText =
                probe.status === 'checking'
                  ? 'Checking connection…'
                  : probe.status === 'connected'
                    ? `Connected · ${probe.latencyMs}ms${probe.serverName ? ` · ${probe.serverName}` : ''}`
                    : probe.status === 'error'
                      ? `Not connected · ${probe.message}`
                      : 'Not verified';
              return (
                <div key={server.id} className="nexora-glass-card rounded-2xl p-3.5">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <Plug className="h-3.5 w-3.5 text-[#D28B96] shrink-0" />
                      <p className="truncate text-sm font-medium text-[#F1DDE0]">{server.name}</p>
                    </div>
                    <p className="mt-1 truncate text-xs text-[#D28B96]/85">{server.url}</p>
                    <p
                      className={`mt-1.5 text-xs ${
                        probe.status === 'connected'
                          ? 'text-[#F1DDE0]'
                          : 'text-[#D28B96]'
                      }`}
                    >
                      {statusText}
                    </p>
                  </div>
                  <div className="mt-3 flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => void onCheckServer(server)}
                      disabled={probe.status === 'checking'}
                      className="nexora-glass-pill min-h-[34px] rounded-full px-3 text-xs font-medium text-[#F1DDE0] disabled:opacity-50 transition-colors"
                    >
                      {probe.status === 'checking' ? 'Testing…' : 'Test connection'}
                    </button>
                    <button
                      type="button"
                      onClick={() => onRemoveServer(server)}
                      aria-label={`Disconnect ${server.name}`}
                      className="min-h-[34px] inline-flex items-center gap-1 rounded-full px-2.5 text-xs text-[#D28B96] hover:bg-[#702B40]/55 hover:text-[#F1DDE0] transition-colors"
                    >
                      <Unplug className="h-3.5 w-3.5" />
                      <span>Remove</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

interface SettingsPanelProps {
  preferences: UserPreferences;
  user?: User | null;
  isSignedIn: boolean;
  onSavePreferences: (next: UserPreferences) => void;
  onRequestConfirm: (dialog: ConfirmDialogState) => void;
  onClearGuestData: () => void;
  supabaseAccessToken?: string | null;
  onOpenSkyWorkspace?: () => void;
}

export function SettingsPanel({
  preferences,
  user = null,
  isSignedIn,
  onSavePreferences,
  onRequestConfirm,
  onClearGuestData,
  supabaseAccessToken = null,
  onOpenSkyWorkspace,
}: SettingsPanelProps) {
  const [draft, setDraft] = useState<UserPreferences>(preferences);
  const [savedNotice, setSavedNotice] = useState(false);
  const [isOwner, setIsOwner] = useState(false);
  const [learningOpen, setLearningOpen] = useState(false);

  useEffect(() => {
    let active = true;
    void learningFetch<{ isOwner: boolean }>('/owner/access', { supabaseAccessToken })
      .then((res) => {
        if (active) setIsOwner(Boolean(res.isOwner));
      })
      .catch(() => {
        if (active) setIsOwner(false);
      });
    return () => {
      active = false;
    };
  }, [supabaseAccessToken, user]);

  const handleSave = (e: FormEvent) => {
    e.preventDefault();
    onSavePreferences({
      ...draft,
      displayName: draft.displayName.trim().slice(0, 120) || (isSignedIn ? 'NEXORA Member' : 'Guest'),
      customInstructions: draft.customInstructions.slice(0, 1000),
    });
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 1800);
  };

  return (
    <div className="space-y-6">
    <form onSubmit={handleSave} className="space-y-5">
      <p className="text-xs leading-relaxed text-[#D28B96]/90">
        Personalize how NEXORA AI addresses you and replies in chats.
      </p>

      <div className="space-y-1.5">
        <label className="block text-xs font-medium text-[#D28B96]" htmlFor="settings-display-name">
          Your name
        </label>
        <input
          id="settings-display-name"
          type="text"
          value={draft.displayName === 'Guest' ? '' : draft.displayName}
          onChange={(e) => setDraft({ ...draft, displayName: e.target.value })}
          placeholder="What should NEXORA call you?"
          maxLength={120}
          className="nexora-input w-full rounded-2xl px-3.5 py-2.5 text-sm"
        />
      </div>

      <div className="space-y-2">
        <span className="block text-xs font-medium text-[#D28B96]">Reply length</span>
        <div className="grid grid-cols-3 gap-1 rounded-2xl border border-[#D28B96]/25 bg-[#1D1015]/45 p-1">
          {([
            { id: 'concise', label: 'Short' },
            { id: 'balanced', label: 'Balanced' },
            { id: 'detailed', label: 'Detailed' },
          ] as Array<{ id: ResponseStyle; label: string }>).map((style) => (
            <button
              key={style.id}
              type="button"
              onClick={() => setDraft({ ...draft, responseStyle: style.id })}
              className={`min-h-[34px] rounded-xl text-xs font-medium transition-colors ${
                draft.responseStyle === style.id
                  ? 'nexora-accent-button font-semibold'
                  : 'text-[#D28B96] hover:text-[#F1DDE0]'
              }`}
            >
              {style.label}
            </button>
          ))}
        </div>
      </div>

      <div className="space-y-1.5">
        <label className="block text-xs font-medium text-[#D28B96]" htmlFor="settings-instructions">
          Personal instructions
        </label>
        <p className="text-[11px] text-[#D28B96]/80">
          Optional — e.g. Reply in Telugu, explain step by step
        </p>
        <textarea
          id="settings-instructions"
          rows={4}
          value={draft.customInstructions}
          onChange={(e) => setDraft({ ...draft, customInstructions: e.target.value })}
          maxLength={1000}
          placeholder="Example: Always answer in simple Telugu with bullet points."
          className="nexora-scroll nexora-input w-full resize-none rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed"
        />
      </div>

      <button
        type="submit"
        className="nexora-accent-button min-h-[42px] w-full rounded-full text-sm font-semibold transition-all"
      >
        {savedNotice ? 'Settings saved' : 'Save settings'}
      </button>

      {!isSignedIn && (
        <div className="border-t border-[#D28B96]/20 pt-4">
          <button
            type="button"
            onClick={() =>
              onRequestConfirm({
                title: 'Clear local conversations?',
                message:
                  'This will permanently remove all local conversations and preferences saved on this device.',
                confirmLabel: 'Clear data',
                destructive: true,
                onConfirm: () => {
                  onClearGuestData();
                },
              })
            }
            className="flex min-h-[40px] w-full items-center justify-center gap-2 rounded-full border border-[#D28B96]/35 text-xs font-medium text-[#D28B96] hover:bg-[#702B40]/45 hover:text-[#F1DDE0] transition-colors"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>Clear local guest history</span>
          </button>
        </div>
      )}

    </form>

      <div className="border-t border-[#D28B96]/20 pt-5 space-y-4">
        <AdaptiveToneCard supabaseAccessToken={supabaseAccessToken} />
        <PWAInstallButton />
        <SkySettingsSection
          supabaseAccessToken={supabaseAccessToken}
          onOpenSkyWorkspace={onOpenSkyWorkspace}
        />
        {isOwner && (
          <button
            type="button"
            onClick={() => setLearningOpen(true)}
            className="nexora-glass-card flex min-h-[44px] w-full items-center justify-between gap-3 rounded-2xl px-4 text-left text-xs font-semibold text-[#F1DDE0] transition-colors hover:border-[#A64C61]"
          >
            <span className="flex items-center gap-2.5">
              <Brain className="h-4 w-4 text-[#D28B96]" />
              <span>Learning Brain &amp; Approvals</span>
            </span>
            <span className="text-[11px] font-normal text-[#D28B96]">Owner</span>
          </button>
        )}
      </div>

      <ProviderSettingsPanel user={user} />

      {learningOpen && isOwner && (
        <LearningBrainDashboard
          supabaseAccessToken={supabaseAccessToken}
          onClose={() => setLearningOpen(false)}
        />
      )}
    </div>
  );
}

export function AboutPanel() {
  return (
    <div className="space-y-4">
      <div className="nexora-glass-card rounded-2xl p-4 space-y-2.5">
        <h3
          className="text-sm font-semibold tracking-[0.12em] text-[#F1DDE0]"
          style={{ fontFamily: 'var(--font-display)' }}
        >
          NEXORA AI
        </h3>
        <p className="text-xs leading-relaxed text-[#D28B96]">
          Your unified personal AI assistant for intelligent conversations, permanent long-term
          memory, historical chat recall, image discovery &amp; generation, video editing, live
          weather, world &amp; Telugu news, market updates, web search, and real-time voice.
        </p>
      </div>

      <div className="nexora-glass-card rounded-2xl p-4 space-y-2">
        <h4 className="text-xs font-semibold tracking-wide text-[#F1DDE0]">
          Privacy &amp; Memory
        </h4>
        <p className="text-[11px] leading-relaxed text-[#D28B96]/90">
          Your memories, projects, and imported chat history stay private to your account and are
          automatically recalled across conversations when relevant. Sensitive keys and passwords
          are automatically redacted before saving.
        </p>
      </div>
    </div>
  );
}

