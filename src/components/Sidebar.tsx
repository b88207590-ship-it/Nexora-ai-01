import { useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  Check,
  History,
  Info,
  MessageSquarePlus,
  Monitor,
  Pencil,
  Search,
  Settings,
  Trash2,
  UserRound,
  X,
} from 'lucide-react';
import type {
  ChatMessage,
  ConfirmDialogState,
  Conversation,
  SidebarSection,
  UserPreferences,
} from '../types';
import { filterConversations, formatRelativeTime, sanitizeTitle } from '../utils/chatUtils';
import type { SupabaseSessionUser } from '../lib/supabaseSession';
import { NexoraBrandMark } from './NexoraBrandMark';
import { AboutPanel, AccountPanel, SettingsPanel } from './SidebarPanels';
import { VoiceHistorySection } from './VoiceHistorySection';

interface SidebarProps {
  open: boolean;
  onClose: () => void;
  activeSection: SidebarSection;
  onSectionChange: (section: SidebarSection) => void;
  conversations: Conversation[];
  messagesByConversation: Record<string, ChatMessage[]>;
  activeConversationId: string | null;
  onNewChat: () => void;
  onSelectConversation: (id: string) => void;
  onRenameConversation: (id: string, title: string) => Promise<void>;
  onDeleteConversation: (conversation: Conversation) => void;
  user: User | null;
  authNotice: string | null;
  isSigningIn: boolean;
  onSignIn: () => void;
  onSignOut: () => void;
  preferences: UserPreferences;
  onSavePreferences: (next: UserPreferences) => void;
  onRequestConfirm: (dialog: ConfirmDialogState) => void;
  onClearGuestData: () => void;
  supabaseUser: SupabaseSessionUser | null;
  supabaseAccessToken: string | null;
  onSupabaseSessionChange: (user: SupabaseSessionUser | null, accessToken: string | null) => void;
  onOpenSkyWorkspace: () => void;
}

const NAV_ITEMS: Array<{ id: SidebarSection; label: string; icon: typeof History }> = [
  { id: 'history', label: 'Chat History', icon: History },
  { id: 'search', label: 'Search Chats', icon: Search },
  { id: 'sky', label: 'NEXORA SKY', icon: Monitor },
  { id: 'account', label: 'Account / Profile', icon: UserRound },
  { id: 'settings', label: 'Settings', icon: Settings },
  { id: 'about', label: 'About NEXORA AI', icon: Info },
];

export function Sidebar(props: SidebarProps) {
  const {
    open,
    onClose,
    activeSection,
    onSectionChange,
    conversations,
    messagesByConversation,
    activeConversationId,
    onNewChat,
    onSelectConversation,
    onRenameConversation,
    onDeleteConversation,
  } = props;

  const [searchQuery, setSearchQuery] = useState('');
  const [historyTab, setHistoryTab] = useState<'chats' | 'voice'>('chats');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editValue, setEditValue] = useState('');

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const filteredConversations = filterConversations(
    conversations,
    activeSection === 'search' ? searchQuery : '',
    messagesByConversation,
  );

  const commitRename = async (id: string) => {
    const cleaned = sanitizeTitle(editValue);
    setEditingId(null);
    if (!cleaned) return;
    await onRenameConversation(id, cleaned);
  };

  return (
    <>
      {/* Backdrop scrim */}
      <div
        aria-hidden="true"
        onClick={onClose}
        className={`fixed inset-0 z-30 bg-[#1D1015]/68 backdrop-blur-[4px] transition-opacity duration-250 ${
          open ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
        }`}
      />

      {/* Slide-out dark burgundy glass drawer */}
      <aside
        aria-label="NEXORA AI navigation"
        aria-hidden={!open}
        className={`nexora-glass-strong fixed top-0 bottom-0 left-0 z-40 flex w-[min(360px,90vw)] flex-col rounded-r-[28px] transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] ${
          open ? 'translate-x-0 pointer-events-auto' : '-translate-x-full pointer-events-none'
        }`}
      >
        {/* Drawer Header */}
        <div className="flex items-center justify-between px-4 py-3.5 border-b border-[#D28B96]/20">
          <div className="flex items-center gap-2.5">
            <NexoraBrandMark size={24} />
            <span
              className="text-sm font-semibold tracking-[0.14em] text-[#F1DDE0]"
              style={{ fontFamily: 'var(--font-display)' }}
            >
              NEXORA AI
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close sidebar"
            className="nexora-glass-pill inline-flex h-9 w-9 items-center justify-center rounded-full text-[#D28B96] hover:text-[#F1DDE0] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D28B96]"
          >
            <X className="h-4.5 w-4.5" />
          </button>
        </div>

        {/* Sidebar Items */}
        <nav className="px-3 pt-3 pb-2.5 border-b border-[#D28B96]/20 space-y-0.5" aria-label="Primary sections">
          <button
            type="button"
            onClick={() => {
              onNewChat();
              onClose();
            }}
            className="nexora-accent-button flex min-h-[42px] w-full items-center gap-3 rounded-2xl px-3.5 text-sm font-semibold transition-all whitespace-nowrap mb-2.5"
          >
            <MessageSquarePlus className="h-4 w-4 shrink-0" />
            <span>New Chat</span>
          </button>

          <div className="space-y-0.5">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const isActive = activeSection === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    if (item.id === 'sky') {
                      props.onOpenSkyWorkspace();
                      onClose();
                      return;
                    }
                    onSectionChange(item.id);
                  }}
                  className={`flex min-h-[40px] w-full items-center gap-3 rounded-2xl px-3 text-sm font-medium transition-colors whitespace-nowrap ${
                    isActive
                      ? 'nexora-nav-active'
                      : 'text-[#F1DDE0]/80 border border-transparent hover:bg-[#702B40]/45 hover:text-[#F1DDE0]'
                  }`}
                >
                  <Icon
                    className={`h-4 w-4 shrink-0 ${isActive ? 'text-[#F1DDE0]' : 'text-[#D28B96]'}`}
                  />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>
        </nav>

        {/* Active Section Content */}
        <div className="nexora-scroll flex-1 overflow-y-auto px-4 pt-4 pb-8">
          {(activeSection === 'history' || activeSection === 'search') && (
            <div className="space-y-3">
              {activeSection === 'search' && (
                <div>
                  <label htmlFor="nexora-search-input" className="sr-only">
                    Search chats
                  </label>
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#D28B96]" />
                    <input
                      id="nexora-search-input"
                      type="search"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Search titles or messages…"
                      autoFocus
                      className="nexora-input w-full rounded-2xl py-2.5 pl-9 pr-3 text-sm"
                    />
                  </div>
                </div>
              )}

              {activeSection === 'history' && (
                <div className="grid grid-cols-2 gap-1 rounded-2xl border border-[#D28B96]/25 bg-[#1D1015]/45 p-1">
                  <button
                    type="button"
                    onClick={() => setHistoryTab('chats')}
                    className={`min-h-[32px] rounded-xl text-xs font-medium transition-colors ${
                      historyTab === 'chats'
                        ? 'nexora-accent-button font-semibold'
                        : 'text-[#D28B96] hover:text-[#F1DDE0]'
                    }`}
                  >
                    Chats
                  </button>
                  <button
                    type="button"
                    onClick={() => setHistoryTab('voice')}
                    className={`min-h-[32px] rounded-xl text-xs font-medium transition-colors ${
                      historyTab === 'voice'
                        ? 'nexora-accent-button font-semibold'
                        : 'text-[#D28B96] hover:text-[#F1DDE0]'
                    }`}
                  >
                    Voice History
                  </button>
                </div>
              )}

              {activeSection === 'history' && historyTab === 'voice' ? (
                <VoiceHistorySection
                  supabaseAccessToken={props.supabaseAccessToken}
                  showInlineSearch={true}
                />
              ) : (
              <>
              <div className="flex items-center justify-between px-0.5">
                <h3 className="text-xs font-semibold tracking-wide text-[#D28B96]">
                  {activeSection === 'search' ? 'Matching Chats' : 'Recent Chats'}
                </h3>
                <span className="text-xs text-[#D28B96]/80 tabular-nums">
                  {filteredConversations.length}
                </span>
              </div>

              {filteredConversations.length === 0 ? (
                <p className="pt-4 text-center text-sm text-[#D28B96]/85">
                  {activeSection === 'search' && searchQuery.trim()
                    ? 'No conversations match your search.'
                    : 'Your conversations will appear here.'}
                </p>
              ) : (
                <ul className="space-y-1.5">
                  {filteredConversations.map((conv) => {
                    const isCurrent = conv.id === activeConversationId;
                    const isEditing = editingId === conv.id;
                    return (
                      <li
                        key={conv.id}
                        className={`group rounded-2xl transition-colors ${
                          isCurrent
                            ? 'nexora-nav-active'
                            : 'border border-transparent hover:bg-[#702B40]/38'
                        }`}
                      >
                        {isEditing ? (
                          <form
                            onSubmit={(e) => {
                              e.preventDefault();
                              void commitRename(conv.id);
                            }}
                            className="flex items-center gap-1.5 p-2"
                          >
                            <input
                              type="text"
                              value={editValue}
                              onChange={(e) => setEditValue(e.target.value)}
                              maxLength={120}
                              autoFocus
                              aria-label={`Rename ${conv.title}`}
                              className="nexora-input min-w-0 flex-1 rounded-xl px-2.5 py-1.5 text-sm"
                            />
                            <button
                              type="submit"
                              aria-label="Save conversation name"
                              className="nexora-accent-button inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl"
                            >
                              <Check className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingId(null)}
                              aria-label="Cancel rename"
                              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-[#D28B96] hover:bg-[#421B29]"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </form>
                        ) : (
                          <div className="flex items-center gap-1 px-2.5 py-2.5">
                            <button
                              type="button"
                              onClick={() => {
                                onSelectConversation(conv.id);
                                onClose();
                              }}
                              className="min-w-0 flex-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D28B96] rounded-xl"
                            >
                              <p className="truncate text-sm font-medium text-[#F1DDE0]">
                                {conv.title}
                              </p>
                              <p className="mt-0.5 truncate text-xs text-[#D28B96]/85">
                                {formatRelativeTime(conv.updatedAt)}
                                {conv.lastMessagePreview ? ` · ${conv.lastMessagePreview}` : ''}
                              </p>
                            </button>
                            <div className="flex shrink-0 items-center gap-0.5 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100 transition-opacity">
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingId(conv.id);
                                  setEditValue(conv.title);
                                }}
                                aria-label={`Rename "${conv.title}"`}
                                className="inline-flex h-8 w-8 items-center justify-center rounded-xl text-[#D28B96] hover:bg-[#421B29] hover:text-[#F1DDE0] transition-colors"
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => onDeleteConversation(conv)}
                                aria-label={`Delete "${conv.title}"`}
                                className="inline-flex h-8 w-8 items-center justify-center rounded-xl text-[#D28B96] hover:bg-[#A64C61]/65 hover:text-[#F1DDE0] transition-colors"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
              {activeSection === 'search' && (
                <div className="border-t border-[#D28B96]/20 pt-4">
                  <VoiceHistorySection
                    supabaseAccessToken={props.supabaseAccessToken}
                    searchQuery={searchQuery}
                    showInlineSearch={false}
                  />
                </div>
              )}
              </>
              )}
            </div>
          )}

          {activeSection === 'account' && (
            <AccountPanel
              user={props.user}
              authNotice={props.authNotice}
              isSigningIn={props.isSigningIn}
              onSignIn={props.onSignIn}
              onSignOut={props.onSignOut}
              supabaseUser={props.supabaseUser}
              supabaseAccessToken={props.supabaseAccessToken}
              onSupabaseSessionChange={props.onSupabaseSessionChange}
            />
          )}

          {activeSection === 'settings' && (
            <SettingsPanel
              preferences={props.preferences}
              user={props.user}
              isSignedIn={Boolean(props.user || props.supabaseUser)}
              onSavePreferences={props.onSavePreferences}
              onRequestConfirm={props.onRequestConfirm}
              onClearGuestData={props.onClearGuestData}
              supabaseAccessToken={props.supabaseAccessToken}
              onOpenSkyWorkspace={() => {
                props.onOpenSkyWorkspace();
                onClose();
              }}
            />
          )}

          {activeSection === 'about' && <AboutPanel />}
        </div>
      </aside>
    </>
  );
}
