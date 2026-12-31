import { useEffect, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  Check,
  ChevronUp,
  History,
  Info,
  LogOut,
  MessageSquarePlus,
  Monitor,
  Pencil,
  Settings,
  Trash2,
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
import { formatPhoneDisplay, type SupabaseSessionUser } from '../lib/supabaseSession';
import { NexoraBrandMark } from './NexoraBrandMark';
import { AboutPanel, SettingsPanel } from './SidebarPanels';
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
  preferences: UserPreferences;
  onSavePreferences: (next: UserPreferences) => void;
  onRequestConfirm: (dialog: ConfirmDialogState) => void;
  onClearGuestData: () => void;
  supabaseUser: SupabaseSessionUser | null;
  supabaseAccessToken: string | null;
  onSupabaseSessionChange: (user: SupabaseSessionUser | null, accessToken: string | null) => void;
  onOpenSkyWorkspace: () => void;
  onLogout: () => void;
}

const NAV_ITEMS: Array<{ id: SidebarSection; label: string; icon: typeof History }> = [
  { id: 'history', label: 'Chat History', icon: History },
  { id: 'sky', label: 'NEXORA SKY', icon: Monitor },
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

  const [historyTab, setHistoryTab] = useState<'chats' | 'voice'>('chats');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editValue, setEditValue] = useState('');
  const [profileOpen, setProfileOpen] = useState(false);
  const [avatarFailed, setAvatarFailed] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const profileContainerRef = useRef<HTMLDivElement | null>(null);

  const formattedPhone = formatPhoneDisplay(props.supabaseUser?.phone);
  const profileName =
    props.supabaseUser?.displayName?.trim() ||
    formattedPhone ||
    props.supabaseUser?.email?.split('@')[0] ||
    'NEXORA Member';
  const profileSubtitle =
    props.supabaseUser?.displayName?.trim()
      ? formattedPhone || props.supabaseUser?.email || ''
      : formattedPhone
        ? 'Verified phone account'
        : props.supabaseUser?.email || '';
  const profileAvatar = props.supabaseUser?.avatarUrl || null;
  const profileInitial = (
    props.supabaseUser?.displayName?.trim() ||
    props.supabaseUser?.email ||
    'N'
  )
    .charAt(0)
    .toUpperCase();

  useEffect(() => {
    setAvatarFailed(false);
  }, [profileAvatar]);

  useEffect(() => {
    if (!open) {
      setProfileOpen(false);
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (profileOpen) {
          setProfileOpen(false);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose, profileOpen]);

  useEffect(() => {
    if (!profileOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (profileContainerRef.current && target && !profileContainerRef.current.contains(target)) {
        setProfileOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [profileOpen]);

  const filteredConversations = filterConversations(
    conversations,
    '',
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
          {activeSection === 'history' && (
            <div className="space-y-3">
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
                  Recent Chats
                </h3>
                <span className="text-xs text-[#D28B96]/80 tabular-nums">
                  {filteredConversations.length}
                </span>
              </div>

              {filteredConversations.length === 0 ? (
                <p className="pt-4 text-center text-sm text-[#D28B96]/85">
                  Your conversations will appear here.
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
              </>
              )}
            </div>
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

        {/* Bottom Profile Area — sole place displaying the signed-in Google account */}
        {props.supabaseUser && (
          <div
            ref={profileContainerRef}
            className="relative shrink-0 border-t border-[#D28B96]/20 px-3 py-3"
          >
            {profileOpen && (
              <div
                role="dialog"
                aria-label="Account profile"
                className="nexora-glass-strong absolute right-3 bottom-full left-3 mb-2 rounded-2xl p-4 shadow-[0_18px_48px_rgba(29,16,21,0.78)]"
              >
                <div className="flex items-center gap-3">
                  {profileAvatar && !avatarFailed ? (
                    <img
                      src={profileAvatar}
                      alt={profileName}
                      referrerPolicy="no-referrer"
                      onError={() => setAvatarFailed(true)}
                      className="h-11 w-11 shrink-0 rounded-full border border-[#D28B96]/55 object-cover"
                    />
                  ) : (
                    <div className="nexora-accent-button flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-sm font-bold">
                      {profileInitial}
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-[#F1DDE0]">
                      {profileName}
                    </p>
                    {profileSubtitle && (
                      <p className="truncate text-xs text-[#D28B96]">{profileSubtitle}</p>
                    )}
                  </div>
                </div>

                <div className="mt-3.5 border-t border-[#D28B96]/18 pt-3">
                  <button
                    type="button"
                    disabled={loggingOut}
                    onClick={() => {
                      setLoggingOut(true);
                      setProfileOpen(false);
                      props.onLogout();
                    }}
                    className="nexora-glass-pill flex min-h-[44px] w-full items-center justify-center gap-2 rounded-full text-sm font-medium text-[#F1DDE0] transition-colors hover:border-[#A64C61] hover:bg-[#702B40]/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D28B96] disabled:opacity-60"
                  >
                    <LogOut className="h-4 w-4 text-[#D28B96]" />
                    <span>{loggingOut ? 'Logging out…' : 'Log out'}</span>
                  </button>
                </div>
              </div>
            )}

            <button
              type="button"
              onClick={() => setProfileOpen((prev) => !prev)}
              aria-expanded={profileOpen}
              aria-label={`Account menu for ${profileName}`}
              className="flex min-h-[52px] w-full items-center gap-3 rounded-2xl border border-[#D28B96]/22 bg-[#421B29]/55 px-3 py-2 text-left transition-colors hover:border-[#A64C61]/70 hover:bg-[#702B40]/45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D28B96]"
            >
              {profileAvatar && !avatarFailed ? (
                <img
                  src={profileAvatar}
                  alt={profileName}
                  referrerPolicy="no-referrer"
                  onError={() => setAvatarFailed(true)}
                  className="h-9 w-9 shrink-0 rounded-full border border-[#D28B96]/50 object-cover"
                />
              ) : (
                <div className="nexora-accent-button flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-xs font-bold">
                  {profileInitial}
                </div>
              )}
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-[#F1DDE0]">{profileName}</p>
                {profileSubtitle && (
                  <p className="truncate text-[11px] text-[#D28B96]/85">{profileSubtitle}</p>
                )}
              </div>
              <ChevronUp
                className={`h-4 w-4 shrink-0 text-[#D28B96] transition-transform duration-200 ${
                  profileOpen ? 'rotate-180' : ''
                }`}
              />
            </button>
          </div>
        )}
      </aside>
    </>
  );
}
