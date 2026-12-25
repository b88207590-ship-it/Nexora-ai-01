import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import { Globe, Menu, SquarePen } from 'lucide-react';
import { ChatInputBar } from './components/ChatInputBar';
import { ConfirmDialog } from './components/ConfirmDialog';
import { ErrorBoundary } from './components/ErrorBoundary';
import { LiveVoiceModal } from './components/LiveVoiceModal';
import { LoginPage } from './components/LoginPage';
import { MessageList } from './components/MessageList';
import { NexoraBrandMark } from './components/NexoraBrandMark';
import { Sidebar } from './components/Sidebar';
import {
  ALL_WORKSPACE_SCOPES,
  CALENDAR_SCOPE,
  clearPluginToken,
  CONTACTS_SCOPE,
  createConversationMessage,
  createUserConversation,
  createUserMcpServer,
  deleteUserConversation,
  deleteUserMcpServer,
  DOCS_SCOPE,
  DRIVE_SCOPE,
  getInMemoryAccessToken,
  GMAIL_SCOPE,
  hasGrantedScope,
  listConversationMessages,
  listUserConversations,
  listUserMcpServers,
  loadUserProfile,
  renameUserConversation,
  saveGeneratedImageMetadata,
  saveUserProfile,
  SHEETS_SCOPE,
  signInWithGoogle,
  signOutAccount,
  subscribeAuthState,
  TASKS_SCOPE,
  updateUserConversationMeta,
} from './lib/firebase';
import { sendChatToSupabaseRouter } from './lib/supabaseRouter';
import {
  deleteMemoryConversation,
  listMemoryConversationMessages,
  listMemoryConversations,
  renameMemoryConversation,
} from './lib/supabaseMemoryClient';
import {
  exchangeGoogleIdTokenForSession,
  getSupabaseSession,
  type SupabaseSessionUser,
} from './lib/supabaseSession';
import { runImageJobAndWait } from './lib/imageBackendClient';
import {
  clearAllGuestData,
  deleteGuestMessages,
  loadGuestConversations,
  loadGuestMcpServers,
  loadGuestMessages,
  loadGuestPreferences,
  saveGuestConversations,
  saveGuestMcpServers,
  saveGuestMessages,
  saveGuestPreferences,
} from './lib/storage';
import {
  fetchGoogleContacts,
  fetchGoogleTasks,
  fetchRecentDriveFiles,
  fetchRecentGmailMessages,
  fetchRecentGoogleDocs,
  fetchRecentGoogleSheets,
  fetchUpcomingCalendarEvents,
  WorkspaceAuthError,
} from './lib/workspaceApi';
import {
  DEFAULT_PREFERENCES,
  type Attachment,
  type ChatMessage,
  type ConfirmDialogState,
  type Conversation,
  type GeneratedImagePayload,
  type ImageAspectRatio,
  type ImageStylePreset,
  type McpProbeState,
  type McpServerConfig,
  type PluginPreviewLine,
  type SidebarSection,
  type UserPreferences,
  type WorkspacePluginId,
  type WorkspacePluginView,
} from './types';
import { routeUserRequest } from './utils/aiRouter';
import {
  createMessagePreview,
  createSafeId,
  generateConversationTitle,
  selectConversationMessages,
  sortConversationsRecentFirst,
} from './utils/chatUtils';

interface PluginRuntimeState {
  connected: boolean;
  busy: boolean;
  error: string | null;
  items: PluginPreviewLine[];
}

const PLUGIN_CATALOG: Array<{
  id: WorkspacePluginId;
  name: string;
  description: string;
  connectedLabel: string;
  emptyText: string;
  primaryScope: string;
  requestScopes: string[];
}> = [
  {
    id: 'gmail',
    name: 'Gmail',
    description: 'Read inbox messages',
    connectedLabel: 'Connected · Read access',
    emptyText: 'No recent inbox messages returned.',
    primaryScope: GMAIL_SCOPE,
    requestScopes: [GMAIL_SCOPE],
  },
  {
    id: 'calendar',
    name: 'Google Calendar',
    description: 'View upcoming events',
    connectedLabel: 'Connected · Read access',
    emptyText: 'No upcoming events found.',
    primaryScope: CALENDAR_SCOPE,
    requestScopes: [CALENDAR_SCOPE],
  },
  {
    id: 'drive',
    name: 'Google Drive',
    description: 'Browse recent files',
    connectedLabel: 'Connected · Read access',
    emptyText: 'No recent files found in Google Drive.',
    primaryScope: DRIVE_SCOPE,
    requestScopes: [DRIVE_SCOPE],
  },
  {
    id: 'docs',
    name: 'Google Docs',
    description: 'View your documents',
    connectedLabel: 'Connected · Read access',
    emptyText: 'No Google Docs found.',
    primaryScope: DOCS_SCOPE,
    requestScopes: [DOCS_SCOPE, DRIVE_SCOPE],
  },
  {
    id: 'sheets',
    name: 'Google Sheets',
    description: 'Read your spreadsheets',
    connectedLabel: 'Connected · Read access',
    emptyText: 'No Google Sheets found.',
    primaryScope: SHEETS_SCOPE,
    requestScopes: [SHEETS_SCOPE, DRIVE_SCOPE],
  },
  {
    id: 'tasks',
    name: 'Google Tasks',
    description: 'View your to-do lists',
    connectedLabel: 'Connected · Read access',
    emptyText: 'No active tasks found.',
    primaryScope: TASKS_SCOPE,
    requestScopes: [TASKS_SCOPE],
  },
  {
    id: 'contacts',
    name: 'Google Contacts',
    description: 'View saved contacts',
    connectedLabel: 'Connected · Read access',
    emptyText: 'No saved contacts found.',
    primaryScope: CONTACTS_SCOPE,
    requestScopes: [CONTACTS_SCOPE],
  },
];

function createEmptyPluginState(): Record<WorkspacePluginId, PluginRuntimeState> {
  return {
    gmail: { connected: false, busy: false, error: null, items: [] },
    calendar: { connected: false, busy: false, error: null, items: [] },
    drive: { connected: false, busy: false, error: null, items: [] },
    docs: { connected: false, busy: false, error: null, items: [] },
    sheets: { connected: false, busy: false, error: null, items: [] },
    tasks: { connected: false, busy: false, error: null, items: [] },
    contacts: { connected: false, busy: false, error: null, items: [] },
  };
}

function NexoraApp() {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarSection, setSidebarSection] = useState<SidebarSection>('history');
  const [webSearchEnabled, setWebSearchEnabled] = useState(false);
  const [liveOpen, setLiveOpen] = useState(false);
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState | null>(null);
  const [toastNotice, setToastNotice] = useState<string | null>(null);

  // Auth state (Firebase Auth preserved + optional Supabase Auth sync session held in memory)
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [supabaseUser, setSupabaseUser] = useState<SupabaseSessionUser | null>(null);
  const [supabaseAccessToken, setSupabaseAccessToken] = useState<string | null>(null);
  const [supabaseSessionChecked, setSupabaseSessionChecked] = useState(false);

  // Conversation & message state (strictly isolated per conversationId)
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [messagesByConversation, setMessagesByConversation] = useState<Record<string, ChatMessage[]>>({});
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);

  // Composer state
  const [inputValue, setInputValue] = useState('');
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const abortControllerRef = useRef<AbortController | null>(null);

  // Preferences & MCP
  const [preferences, setPreferences] = useState<UserPreferences>(DEFAULT_PREFERENCES);
  const [mcpServers, setMcpServers] = useState<McpServerConfig[]>([]);
  const [mcpProbeStates, setMcpProbeStates] = useState<Record<string, McpProbeState>>({});

  // Plugins (strictly truthful — never pre-connected!)
  const [pluginState, setPluginState] = useState<Record<WorkspacePluginId, PluginRuntimeState>>(
    createEmptyPluginState,
  );
  const [connectingAllPlugins, setConnectingAllPlugins] = useState(false);

  const showToast = useCallback((message: string) => {
    setToastNotice(message);
    window.setTimeout(() => {
      setToastNotice((prev) => (prev === message ? null : prev));
    }, 3200);
  }, []);

  // Restore Supabase Auth session from HttpOnly refresh cookie (access token kept in React memory only)
  useEffect(() => {
    let active = true;
    const params = new URLSearchParams(window.location.search);
    const authStatus = params.get('auth_status');
    const authError = params.get('auth_error');
    if (authStatus || authError) {
      window.history.replaceState({}, '', window.location.pathname);
      if (authError) {
        const friendly =
          authError === 'google_not_enabled'
            ? 'Google sign-in is turned OFF in your cloud project (Authentication → Providers → Google). Turn it ON with the exact Redirect URL below.'
            : authError;
        setAuthNotice(friendly);
      } else if (authStatus === 'signed_in') {
        showToast('Signed in with Google.');
      }
    }
    void getSupabaseSession()
      .then((session) => {
        if (!active) return;
        if (session.authenticated && session.user && session.accessToken) {
          setSupabaseUser(session.user);
          setSupabaseAccessToken(session.accessToken);
        }
      })
      .finally(() => {
        if (active) setSupabaseSessionChecked(true);
      });
    return () => {
      active = false;
    };
  }, [showToast]);

  // Load saved conversations from Supabase when Supabase Auth session is active
  useEffect(() => {
    if (!supabaseUser || !supabaseAccessToken) return;
    let active = true;
    void listMemoryConversations(supabaseAccessToken, 40, 0)
      .then(({ items }) => {
        if (!active || !items.length) return;
        const mapped: Conversation[] = items.map((row) => ({
          id: row.id,
          ownerId: supabaseUser.id,
          title: row.title || 'New conversation',
          lastMessagePreview: row.last_message_preview || '',
          messageCount: row.message_count || 0,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        }));
        setConversations((prev) => {
          const byId = new Map<string, Conversation>();
          for (const c of prev) byId.set(c.id, c);
          for (const c of mapped) {
            if (!byId.has(c.id) || Date.parse(c.updatedAt) >= Date.parse(byId.get(c.id)!.updatedAt)) {
              byId.set(c.id, c);
            }
          }
          return sortConversationsRecentFirst([...byId.values()]);
        });
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [supabaseUser, supabaseAccessToken]);

  // Load initial guest or authenticated state
  useEffect(() => {
    const unsubscribe = subscribeAuthState(async (signedInUser) => {
      setUser(signedInUser);
      setAuthReady(true);

      if (!signedInUser) {
        setPluginState(createEmptyPluginState());
        const guestConvs = sortConversationsRecentFirst(loadGuestConversations());
        setConversations(guestConvs);
        setMessagesByConversation({});
        setPreferences(loadGuestPreferences());
        setMcpServers(loadGuestMcpServers());
        return;
      }

      // Sync plugin flags strictly from in-memory granted scopes (and verified loads)
      setPluginState((prev) => {
        const next = { ...prev };
        for (const def of PLUGIN_CATALOG) {
          if (!hasGrantedScope(def.primaryScope)) {
            next[def.id] = { ...next[def.id], connected: false };
          }
        }
        return next;
      });

      try {
        const [cloudConvs, profile, servers] = await Promise.all([
          listUserConversations(signedInUser.uid),
          loadUserProfile(signedInUser.uid),
          listUserMcpServers(signedInUser.uid),
        ]);
        setConversations(sortConversationsRecentFirst(cloudConvs));
        setMessagesByConversation({});
        setPreferences(
          profile || {
            ...DEFAULT_PREFERENCES,
            displayName: signedInUser.displayName || 'NEXORA Member',
          },
        );
        setMcpServers(servers);
      } catch {
        showToast('Unable to load cloud history right now.');
      }
    });
    return unsubscribe;
  }, [showToast]);

  // Load messages when selecting an existing conversation
  const handleSelectConversation = useCallback(
    async (convId: string) => {
      setActiveConversationId(convId);
      if (user) {
        try {
          const msgs = await listConversationMessages(user.uid, convId);
          setMessagesByConversation((prev) => ({
            ...prev,
            [convId]: msgs.filter((m) => m.conversationId === convId),
          }));
        } catch {
          showToast('Could not load conversation messages.');
        }
      } else {
        const localMsgs = loadGuestMessages(convId);
        if (localMsgs.length > 0) {
          setMessagesByConversation((prev) => ({
            ...prev,
            [convId]: localMsgs,
          }));
        } else if (supabaseAccessToken) {
          try {
            const { items } = await listMemoryConversationMessages(supabaseAccessToken, convId, 80, 0);
            const restored: ChatMessage[] = items
              .filter((r) => r.role === 'user' || r.role === 'assistant')
              .map((r) => ({
                id: r.id,
                conversationId: r.conversation_id,
                role: r.role === 'assistant' ? 'assistant' : 'user',
                content: r.content,
                createdAt: r.created_at,
              }));
            setMessagesByConversation((prev) => ({
              ...prev,
              [convId]: restored,
            }));
          } catch {
            setMessagesByConversation((prev) => ({
              ...prev,
              [convId]: [],
            }));
          }
        } else {
          setMessagesByConversation((prev) => ({
            ...prev,
            [convId]: localMsgs,
          }));
        }
      }
    },
    [user, supabaseAccessToken, showToast],
  );

  const activeMessages = useMemo(
    () => selectConversationMessages(messagesByConversation, activeConversationId),
    [messagesByConversation, activeConversationId],
  );

  const handleNewChat = useCallback(() => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setIsStreaming(false);
    setActiveConversationId(null);
    setInputValue('');
    setAttachments([]);
  }, []);

  const handleStopStreaming = useCallback(() => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setIsStreaming(false);
  }, []);

  const streamAssistantReply = useCallback(
    async (
      convId: string,
      historyForApi: ChatMessage[],
      assistantMsgId: string,
      isFirstTurn: boolean,
      conversationTitle: string,
    ) => {
      const controller = new AbortController();
      abortControllerRef.current = controller;
      setIsStreaming(true);

      let accumulated = '';
      let streamError: string | null = null;

      try {
        const result = await sendChatToSupabaseRouter({
          messages: historyForApi.map((m) => ({
            role: m.role,
            content: m.content,
            attachments: m.attachments?.map((a) => ({
              name: a.name,
              mimeType: a.mimeType,
              data: a.data,
            })),
          })),
          userName:
            preferences.displayName !== 'Guest'
              ? preferences.displayName
              : user?.displayName || '',
          customInstructions: preferences.customInstructions,
          responseStyle: preferences.responseStyle,
          webSearchEnabled,
          conversationId: convId,
          memoryEnabled: true,
          supabaseAccessToken: supabaseAccessToken || undefined,
          signal: controller.signal,
          enableLocalFallback: true,
          onDelta: (chunk) => {
            accumulated += chunk;
            setMessagesByConversation((prev) => {
              const list = prev[convId] || [];
              return {
                ...prev,
                [convId]: list.map((m) =>
                  m.id === assistantMsgId ? { ...m, content: accumulated, isStreaming: true } : m,
                ),
              };
            });
          },
        });
        if (result.error) {
          streamError = result.error;
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          // User stopped generation intentionally
        } else {
          streamError =
            err instanceof Error
              ? err.message
              : 'NEXORA AI could not reach the server. Please try again.';
        }
      } finally {
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
        setIsStreaming(false);
      }

      const finalNow = new Date().toISOString();
      let finalizedList: ChatMessage[] = [];
      setMessagesByConversation((prev) => {
        const list = prev[convId] || [];
        const updated = list.map((m) =>
          m.id === assistantMsgId
            ? {
                ...m,
                content: accumulated,
                isStreaming: false,
                error: streamError || undefined,
              }
            : m,
        );
        finalizedList = updated;
        return { ...prev, [convId]: updated };
      });

      const previewSource = accumulated || historyForApi[historyForApi.length - 1]?.content || '';
      const preview = createMessagePreview(previewSource);

      setConversations((prev) => {
        const next = prev.map((c) =>
          c.id === convId
            ? {
                ...c,
                lastMessagePreview: preview,
                messageCount: Math.max(c.messageCount, finalizedList.length),
                updatedAt: finalNow,
              }
            : c,
        );
        const sorted = sortConversationsRecentFirst(next);
        if (!user) {
          saveGuestConversations(sorted);
        }
        return sorted;
      });

      if (!user) {
        saveGuestMessages(convId, finalizedList);
      } else if (!streamError && accumulated) {
        try {
          await createConversationMessage(user.uid, convId, {
            id: assistantMsgId,
            conversationId: convId,
            role: 'assistant',
            content: accumulated,
            createdAt: finalNow,
          });
          await updateUserConversationMeta(user.uid, convId, {
            lastMessagePreview: preview,
            messageCount: historyForApi.length + 1,
            ...(isFirstTurn ? { title: conversationTitle } : {}),
          });
        } catch {
          showToast('Reply received, but cloud sync failed.');
        }
      }
    },
    [
      preferences.customInstructions,
      preferences.displayName,
      preferences.responseStyle,
      user,
      supabaseAccessToken,
      showToast,
      webSearchEnabled,
    ],
  );

  const generateImageReply = useCallback(
    async (options: {
      convId: string;
      assistantMsgId: string;
      rawPrompt: string;
      enhancedPrompt: string;
      style: ImageStylePreset;
      aspectRatio: ImageAspectRatio;
      mode: 'generate' | 'edit';
      referenceImage?: { data: string; mimeType: string };
      isFirstTurn: boolean;
      conversationTitle: string;
      totalMessagesCount: number;
    }) => {
      setIsStreaming(true);
      try {
        const { job } = await runImageJobAndWait({
          jobType: options.mode === 'edit' ? 'edit' : 'generate',
          prompt: options.rawPrompt,
          rawPrompt: options.rawPrompt,
          style: options.style,
          aspectRatio: options.aspectRatio,
          preferFreePhoto: options.mode === 'generate' && !options.referenceImage,
          referenceImage: options.referenceImage,
          accessToken: supabaseAccessToken || undefined,
        });

        const payload = job.result_payload;
        if (job.status !== 'completed' || !payload || (!payload.data && !payload.imageUrl)) {
          throw new Error(job.error_message || 'Unable to generate image right now.');
        }

        const now = new Date().toISOString();
        const mimeType = payload.mimeType || 'image/png';
        const isFreePhoto = payload.provider === 'free_photo' || payload.mode === 'search';
        const generated: GeneratedImagePayload = {
          id: createSafeId('img'),
          dataUrl: payload.data ? `data:${mimeType};base64,${payload.data}` : payload.imageUrl || '',
          mimeType,
          prompt: options.rawPrompt,
          style: options.style,
          aspectRatio: payload.aspectRatio || options.aspectRatio,
          mode: isFreePhoto || payload.mode === 'search' ? 'generate' : (payload.mode as 'generate' | 'edit' | 'variation') || options.mode,
          width: payload.width,
          height: payload.height,
          model: payload.model,
          provider: payload.provider,
          createdAt: now,
        };

        const captionText = isFreePhoto
          ? `Free photo${payload.source ? ` (${payload.source}${payload.license ? ` · ${payload.license}` : ''})` : ''}: ${options.rawPrompt}`
          : `Generated image: ${options.rawPrompt}`;

        let finalized: ChatMessage[] = [];
        setMessagesByConversation((prev) => {
          const list = prev[options.convId] || [];
          const updated = list.map((m) =>
            m.id === options.assistantMsgId
              ? {
                  ...m,
                  content: captionText,
                  generatedImage: generated,
                  isGeneratingImage: false,
                  isStreaming: false,
                  error: undefined,
                }
              : m,
          );
          finalized = updated;
          return { ...prev, [options.convId]: updated };
        });

        const preview = createMessagePreview(`Image: ${options.rawPrompt}`);
        setConversations((prev) => {
          const next = prev.map((c) =>
            c.id === options.convId
              ? {
                  ...c,
                  lastMessagePreview: preview,
                  messageCount: Math.max(c.messageCount, finalized.length),
                  updatedAt: now,
                }
              : c,
          );
          const sorted = sortConversationsRecentFirst(next);
          if (!user) saveGuestConversations(sorted);
          return sorted;
        });

        if (!user) {
          saveGuestMessages(options.convId, finalized);
        } else {
          try {
            await createConversationMessage(user.uid, options.convId, {
              id: options.assistantMsgId,
              conversationId: options.convId,
              role: 'assistant',
              content: `[Generated ${generated.mode === 'edit' ? 'edited ' : ''}image · ${generated.style} · ${generated.aspectRatio}] ${options.rawPrompt}`,
              createdAt: now,
            });
            await saveGeneratedImageMetadata(user.uid, options.convId, generated);
            await updateUserConversationMeta(user.uid, options.convId, {
              lastMessagePreview: preview,
              messageCount: options.totalMessagesCount,
              ...(options.isFirstTurn ? { title: options.conversationTitle } : {}),
            });
          } catch {
            showToast('Image created, but cloud metadata sync failed.');
          }
        }
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Unable to generate image right now.';
        setMessagesByConversation((prev) => {
          const list = prev[options.convId] || [];
          return {
            ...prev,
            [options.convId]: list.map((m) =>
              m.id === options.assistantMsgId
                ? {
                    ...m,
                    isGeneratingImage: false,
                    isStreaming: false,
                    error: message,
                  }
                : m,
            ),
          };
        });
      } finally {
        setIsStreaming(false);
      }
    },
    [showToast, user, supabaseAccessToken],
  );

  const handleSend = useCallback(async () => {
    const trimmed = inputValue.trim();
    if ((!trimmed && attachments.length === 0) || isStreaming) return;

    const now = new Date().toISOString();
    const isNew = !activeConversationId;
    const convId = activeConversationId || createSafeId('conv');
    const title = isNew
      ? generateConversationTitle(trimmed || attachments[0]?.name || 'New conversation')
      : conversations.find((c) => c.id === convId)?.title || 'Conversation';

    const priorMsgs = isNew ? [] : selectConversationMessages(messagesByConversation, convId);
    const attachedImage = attachments.find((a) => a.mimeType.startsWith('image/') && a.data);
    const recentGenerated = [...priorMsgs].reverse().find((m) => m.generatedImage?.dataUrl)?.generatedImage;

    // Intelligent request routing (chat vs vision vs image_generate vs image_edit)
    const decision = routeUserRequest({
      text: trimmed,
      hasImageAttachment: Boolean(attachedImage),
      hasRecentGeneratedImage: Boolean(recentGenerated),
    });
    const isImageTask = decision.task === 'image_generate' || decision.task === 'image_edit';

    const userMessage: ChatMessage = {
      id: createSafeId('msg'),
      conversationId: convId,
      role: 'user',
      content: trimmed,
      createdAt: now,
      attachments: attachments.length > 0 ? attachments : undefined,
    };

    const assistantMsgId = createSafeId('msg');
    const assistantPlaceholder: ChatMessage = {
      id: assistantMsgId,
      conversationId: convId,
      role: 'assistant',
      content: '',
      createdAt: now,
      isStreaming: !isImageTask,
      isGeneratingImage: isImageTask,
      imagePrompt: isImageTask ? trimmed : undefined,
    };

    const historyForApi = [...priorMsgs, userMessage];
    const nextList = [...historyForApi, assistantPlaceholder];

    setInputValue('');
    setAttachments([]);
    setActiveConversationId(convId);
    setMessagesByConversation((prev) => ({
      ...prev,
      [convId]: nextList,
    }));

    const ownerId = user?.uid || 'guest';
    const preview = createMessagePreview(trimmed || attachments[0]?.name || '');

    if (isNew) {
      const newConv: Conversation = {
        id: convId,
        ownerId,
        title,
        lastMessagePreview: preview,
        messageCount: 1,
        createdAt: now,
        updatedAt: now,
      };
      setConversations((prev) => {
        const sorted = sortConversationsRecentFirst([newConv, ...prev]);
        if (!user) saveGuestConversations(sorted);
        return sorted;
      });
      if (user) {
        try {
          await createUserConversation(user.uid, newConv);
          await createConversationMessage(user.uid, convId, userMessage);
        } catch {
          showToast('Could not save conversation to cloud.');
        }
      } else {
        saveGuestMessages(convId, nextList);
      }
    } else {
      setConversations((prev) => {
        const next = prev.map((c) =>
          c.id === convId
            ? { ...c, lastMessagePreview: preview, messageCount: historyForApi.length, updatedAt: now }
            : c,
        );
        const sorted = sortConversationsRecentFirst(next);
        if (!user) saveGuestConversations(sorted);
        return sorted;
      });
      if (user) {
        try {
          await createConversationMessage(user.uid, convId, userMessage);
          await updateUserConversationMeta(user.uid, convId, {
            lastMessagePreview: preview,
            messageCount: historyForApi.length,
          });
        } catch {
          showToast('Could not sync message to cloud.');
        }
      } else {
        saveGuestMessages(convId, nextList);
      }
    }

    if (isImageTask) {
      let refImage: { data: string; mimeType: string } | undefined;
      if (decision.task === 'image_edit') {
        if (attachedImage) {
          refImage = { data: attachedImage.data, mimeType: attachedImage.mimeType };
        } else if (recentGenerated?.dataUrl) {
          const comma = recentGenerated.dataUrl.indexOf(',');
          if (comma >= 0) {
            refImage = {
              data: recentGenerated.dataUrl.slice(comma + 1),
              mimeType: recentGenerated.mimeType,
            };
          }
        }
      }
      await generateImageReply({
        convId,
        assistantMsgId,
        rawPrompt: trimmed,
        enhancedPrompt: decision.enhancedPrompt,
        style: decision.style,
        aspectRatio: decision.aspectRatio,
        mode: decision.task === 'image_edit' ? 'edit' : 'generate',
        referenceImage: refImage,
        isFirstTurn: isNew,
        conversationTitle: title,
        totalMessagesCount: historyForApi.length + 1,
      });
      return;
    }

    await streamAssistantReply(convId, historyForApi, assistantMsgId, isNew, title);
  }, [
    activeConversationId,
    attachments,
    conversations,
    generateImageReply,
    inputValue,
    isStreaming,
    messagesByConversation,
    streamAssistantReply,
    user,
    showToast,
  ]);

  const handleRegenerateImage = useCallback(
    async (msg: ChatMessage) => {
      if (!activeConversationId || !msg.generatedImage || isStreaming) return;
      const img = msg.generatedImage;
      setMessagesByConversation((prev) => ({
        ...prev,
        [activeConversationId]: (prev[activeConversationId] || []).map((m) =>
          m.id === msg.id
            ? { ...m, isGeneratingImage: true, generatedImage: undefined, error: undefined, imagePrompt: img.prompt }
            : m,
        ),
      }));
      const convTitle =
        conversations.find((c) => c.id === activeConversationId)?.title || 'Conversation';
      await generateImageReply({
        convId: activeConversationId,
        assistantMsgId: msg.id,
        rawPrompt: img.prompt,
        enhancedPrompt: img.prompt,
        style: img.style,
        aspectRatio: img.aspectRatio,
        mode: 'generate',
        isFirstTurn: false,
        conversationTitle: convTitle,
        totalMessagesCount: selectConversationMessages(messagesByConversation, activeConversationId).length,
      });
    },
    [activeConversationId, conversations, generateImageReply, isStreaming, messagesByConversation],
  );

  const handleEditImage = useCallback(
    (img: GeneratedImagePayload) => {
      const comma = img.dataUrl.indexOf(',');
      const base64 = comma >= 0 ? img.dataUrl.slice(comma + 1) : '';
      if (!base64) return;
      const att: Attachment = {
        id: createSafeId('att'),
        name: `edit-${img.id}.png`,
        mimeType: img.mimeType || 'image/png',
        size: Math.round((base64.length * 3) / 4),
        data: base64,
        previewUrl: img.dataUrl,
      };
      setAttachments((prev) => [att, ...prev.slice(0, 3)]);
      setInputValue('Edit this image: ');
      showToast('Image attached — describe the change you want.');
    },
    [showToast],
  );

  const handleRetryMessage = useCallback(
    async (assistantMsgId: string) => {
      if (!activeConversationId || isStreaming) return;
      const list = selectConversationMessages(messagesByConversation, activeConversationId);
      const idx = list.findIndex((m) => m.id === assistantMsgId);
      if (idx <= 0) return;
      const targetMsg = list[idx];
      const priorUser = [...list.slice(0, idx)].reverse().find((m) => m.role === 'user');
      const convTitle =
        conversations.find((c) => c.id === activeConversationId)?.title || 'Conversation';

      if (targetMsg.imagePrompt && priorUser) {
        const decision = routeUserRequest({
          text: targetMsg.imagePrompt,
          hasImageAttachment: Boolean(priorUser.attachments?.some((a) => a.mimeType.startsWith('image/'))),
        });
        setMessagesByConversation((prev) => ({
          ...prev,
          [activeConversationId]: list.map((m) =>
            m.id === assistantMsgId
              ? { ...m, content: '', error: undefined, isGeneratingImage: true }
              : m,
          ),
        }));
        const refAtt = priorUser.attachments?.find((a) => a.mimeType.startsWith('image/') && a.data);
        await generateImageReply({
          convId: activeConversationId,
          assistantMsgId,
          rawPrompt: targetMsg.imagePrompt,
          enhancedPrompt: decision.enhancedPrompt,
          style: decision.style,
          aspectRatio: decision.aspectRatio,
          mode: refAtt ? 'edit' : 'generate',
          referenceImage: refAtt ? { data: refAtt.data, mimeType: refAtt.mimeType } : undefined,
          isFirstTurn: false,
          conversationTitle: convTitle,
          totalMessagesCount: list.length,
        });
        return;
      }

      const priorHistory = list.slice(0, idx).filter((m) => !m.error);
      setMessagesByConversation((prev) => ({
        ...prev,
        [activeConversationId]: list.map((m) =>
          m.id === assistantMsgId ? { ...m, content: '', error: undefined, isStreaming: true } : m,
        ),
      }));

      await streamAssistantReply(
        activeConversationId,
        priorHistory,
        assistantMsgId,
        false,
        convTitle,
      );
    },
    [activeConversationId, conversations, generateImageReply, isStreaming, messagesByConversation, streamAssistantReply],
  );

  const handleRegenerateText = useCallback(
    async (assistantMsgId: string) => {
      await handleRetryMessage(assistantMsgId);
    },
    [handleRetryMessage],
  );

  const handleRenameConversation = useCallback(
    async (id: string, newTitle: string) => {
      const now = new Date().toISOString();
      setConversations((prev) => {
        const next = prev.map((c) => (c.id === id ? { ...c, title: newTitle, updatedAt: now } : c));
        const sorted = sortConversationsRecentFirst(next);
        if (!user) saveGuestConversations(sorted);
        return sorted;
      });
      if (user) {
        try {
          await renameUserConversation(user.uid, id, newTitle);
        } catch {
          showToast('Could not rename conversation.');
        }
      }
      if (supabaseAccessToken) {
        try {
          await renameMemoryConversation(supabaseAccessToken, id, newTitle);
        } catch {
          showToast('Renamed locally; cloud sync will retry next time.');
        }
      }
    },
    [user, supabaseAccessToken, showToast],
  );

  const requestDeleteConversation = useCallback(
    (conversation: Conversation) => {
      setConfirmDialog({
        title: 'Delete conversation?',
        message: `"${conversation.title}" and all of its messages will be permanently removed.`,
        confirmLabel: 'Delete',
        destructive: true,
        onConfirm: async () => {
          setConfirmDialog(null);
          setConversations((prev) => {
            const next = prev.filter((c) => c.id !== conversation.id);
            if (!user) saveGuestConversations(next);
            return next;
          });
          setMessagesByConversation((prev) => {
            const copy = { ...prev };
            delete copy[conversation.id];
            return copy;
          });
          if (activeConversationId === conversation.id) {
            setActiveConversationId(null);
          }
          if (user) {
            try {
              await deleteUserConversation(user.uid, conversation.id);
            } catch {
              showToast('Could not delete conversation from cloud.');
            }
          } else {
            deleteGuestMessages(conversation.id);
          }
          if (supabaseAccessToken) {
            try {
              await deleteMemoryConversation(supabaseAccessToken, conversation.id);
            } catch {
              showToast('Removed locally; cloud delete did not complete.');
            }
          }
        },
      });
    },
    [activeConversationId, user, supabaseAccessToken, showToast],
  );

  // Account auth handlers
  const handleSignIn = useCallback(async () => {
    setIsSigningIn(true);
    setAuthNotice(null);
    try {
      const res = await signInWithGoogle();
      if (res.idToken) {
        const bridged = await exchangeGoogleIdTokenForSession(res.idToken).catch(() => null);
        if (bridged?.authenticated && bridged.user && bridged.accessToken) {
          setSupabaseUser(bridged.user);
          setSupabaseAccessToken(bridged.accessToken);
        }
      }
      showToast('Signed in to NEXORA AI.');
    } catch {
      setAuthNotice('Sign-in was cancelled or blocked. Allow pop-ups and try again.');
    } finally {
      setIsSigningIn(false);
    }
  }, [showToast]);

  const handleSignOut = useCallback(async () => {
    try {
      await signOutAccount();
      setActiveConversationId(null);
      setPluginState(createEmptyPluginState());
      showToast('Signed out.');
    } catch {
      showToast('Could not sign out right now.');
    }
  }, [showToast]);

  // Real Google Workspace plugins (Gmail, Calendar, Drive, Docs, Sheets, Tasks, Contacts)
  const loadPluginData = useCallback(async (id: WorkspacePluginId, token: string) => {
    const def = PLUGIN_CATALOG.find((p) => p.id === id);
    if (!def) return;
    setPluginState((prev) => ({
      ...prev,
      [id]: { ...prev[id], busy: true, error: null },
    }));
    try {
      let items: PluginPreviewLine[] = [];
      if (id === 'gmail') {
        const rows = await fetchRecentGmailMessages(token, 5);
        items = rows.map((m) => ({ id: m.id, primary: m.subject, secondary: m.from }));
      } else if (id === 'calendar') {
        const rows = await fetchUpcomingCalendarEvents(token, 5);
        items = rows.map((ev) => ({
          id: ev.id,
          primary: ev.summary,
          secondary: ev.start ? new Date(ev.start).toLocaleString() : 'Scheduled',
        }));
      } else if (id === 'drive') {
        const rows = await fetchRecentDriveFiles(token, 5);
        items = rows.map((f) => ({
          id: f.id,
          primary: f.name,
          secondary: f.modifiedTime ? `Updated ${new Date(f.modifiedTime).toLocaleDateString()}` : undefined,
        }));
      } else if (id === 'docs') {
        const rows = await fetchRecentGoogleDocs(token, 5);
        items = rows.map((f) => ({
          id: f.id,
          primary: f.name,
          secondary: f.modifiedTime ? `Updated ${new Date(f.modifiedTime).toLocaleDateString()}` : undefined,
        }));
      } else if (id === 'sheets') {
        const rows = await fetchRecentGoogleSheets(token, 5);
        items = rows.map((f) => ({
          id: f.id,
          primary: f.name,
          secondary: f.modifiedTime ? `Updated ${new Date(f.modifiedTime).toLocaleDateString()}` : undefined,
        }));
      } else if (id === 'tasks') {
        const rows = await fetchGoogleTasks(token, 5);
        items = rows.map((t) => ({
          id: t.id,
          primary: t.title,
          secondary: t.due ? `Due ${new Date(t.due).toLocaleDateString()}` : t.listTitle,
        }));
      } else if (id === 'contacts') {
        const rows = await fetchGoogleContacts(token, 5);
        items = rows.map((c) => ({
          id: c.id,
          primary: c.name,
          secondary: c.email || c.phone,
        }));
      }

      setPluginState((prev) => ({
        ...prev,
        [id]: { connected: true, busy: false, error: null, items },
      }));
    } catch (err) {
      if (err instanceof WorkspaceAuthError) {
        clearPluginToken(def.primaryScope);
      }
      setPluginState((prev) => ({
        ...prev,
        [id]: {
          ...prev[id],
          connected: err instanceof WorkspaceAuthError ? false : prev[id].connected,
          busy: false,
          error: err instanceof Error ? err.message : `Unable to read ${def.name}.`,
        },
      }));
    }
  }, []);

  const handleConnectPlugin = useCallback(
    async (id: WorkspacePluginId) => {
      const def = PLUGIN_CATALOG.find((p) => p.id === id);
      if (!def) return;
      setPluginState((prev) => ({
        ...prev,
        [id]: { ...prev[id], busy: true, error: null },
      }));
      try {
        const scopesToRequest = new Set<string>(def.requestScopes);
        for (const p of PLUGIN_CATALOG) {
          if (pluginState[p.id].connected) {
            for (const s of p.requestScopes) scopesToRequest.add(s);
          }
        }
        const result = await signInWithGoogle({ scopes: Array.from(scopesToRequest) });
        if (!result.accessToken) {
          throw new Error('Authorization did not return an access token.');
        }
        await loadPluginData(id, result.accessToken);
      } catch {
        setPluginState((prev) => ({
          ...prev,
          [id]: {
            ...prev[id],
            connected: false,
            busy: false,
            error: `${def.name} authorization was cancelled or denied.`,
          },
        }));
      }
    },
    [loadPluginData, pluginState],
  );

  const handleConnectAllPlugins = useCallback(async () => {
    setConnectingAllPlugins(true);
    try {
      const result = await signInWithGoogle({ scopes: [...ALL_WORKSPACE_SCOPES] });
      if (!result.accessToken) {
        throw new Error('Authorization did not return an access token.');
      }
      await Promise.all(PLUGIN_CATALOG.map((def) => loadPluginData(def.id, result.accessToken!)));
    } catch {
      showToast('Google Workspace authorization was cancelled or denied.');
    } finally {
      setConnectingAllPlugins(false);
    }
  }, [loadPluginData, showToast]);

  const handleRefreshPlugin = useCallback(
    (id: WorkspacePluginId) => {
      const token = getInMemoryAccessToken();
      if (token) void loadPluginData(id, token);
      else void handleConnectPlugin(id);
    },
    [handleConnectPlugin, loadPluginData],
  );

  const handleDisconnectPlugin = useCallback((id: WorkspacePluginId) => {
    const def = PLUGIN_CATALOG.find((p) => p.id === id);
    if (!def) return;
    setConfirmDialog({
      title: `Disconnect ${def.name}?`,
      message: `NEXORA AI will clear its in-memory ${def.name} access and stop reading your ${def.name} data.`,
      confirmLabel: 'Disconnect',
      onConfirm: () => {
        setConfirmDialog(null);
        clearPluginToken(def.primaryScope);
        setPluginState((prev) => ({
          ...prev,
          [id]: { connected: false, busy: false, error: null, items: [] },
        }));
      },
    });
  }, []);

  const pluginViews = useMemo<WorkspacePluginView[]>(
    () =>
      PLUGIN_CATALOG.map((def) => ({
        id: def.id,
        name: def.name,
        description: def.description,
        connectedLabel: def.connectedLabel,
        connected: pluginState[def.id].connected,
        busy: pluginState[def.id].busy,
        error: pluginState[def.id].error,
        emptyText: def.emptyText,
        items: pluginState[def.id].items,
      })),
    [pluginState],
  );

  // MCP Server connections
  const handleCheckMcpServer = useCallback(async (server: McpServerConfig) => {
    setMcpProbeStates((prev) => ({ ...prev, [server.id]: { status: 'checking' } }));
    try {
      const res = await fetch('/api/mcp/probe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: server.url }),
      });
      const json = (await res.json()) as {
        reachable?: boolean;
        latencyMs?: number;
        serverName?: string;
        error?: string;
      };
      if (json.reachable) {
        setMcpProbeStates((prev) => ({
          ...prev,
          [server.id]: {
            status: 'connected',
            latencyMs: json.latencyMs ?? 0,
            serverName: json.serverName,
          },
        }));
      } else {
        setMcpProbeStates((prev) => ({
          ...prev,
          [server.id]: {
            status: 'error',
            message: json.error || 'Endpoint unreachable.',
          },
        }));
      }
    } catch {
      setMcpProbeStates((prev) => ({
        ...prev,
        [server.id]: { status: 'error', message: 'Unable to probe server.' },
      }));
    }
  }, []);

  const handleAddMcpServer = useCallback(
    async (name: string, url: string) => {
      const now = new Date().toISOString();
      const server: McpServerConfig = {
        id: createSafeId('mcp'),
        ownerId: user?.uid || 'guest',
        name,
        url,
        createdAt: now,
        updatedAt: now,
      };
      setMcpServers((prev) => {
        const next = [server, ...prev];
        if (!user) saveGuestMcpServers(next);
        return next;
      });
      if (user) {
        await createUserMcpServer(user.uid, server);
      }
      void handleCheckMcpServer(server);
    },
    [handleCheckMcpServer, user],
  );

  const handleRemoveMcpServer = useCallback(
    (server: McpServerConfig) => {
      setConfirmDialog({
        title: 'Remove MCP connection?',
        message: `Remove "${server.name}" (${server.url}) from your NEXORA AI connections?`,
        confirmLabel: 'Remove',
        destructive: true,
        onConfirm: async () => {
          setConfirmDialog(null);
          setMcpServers((prev) => {
            const next = prev.filter((s) => s.id !== server.id);
            if (!user) saveGuestMcpServers(next);
            return next;
          });
          setMcpProbeStates((prev) => {
            const copy = { ...prev };
            delete copy[server.id];
            return copy;
          });
          if (user) {
            try {
              await deleteUserMcpServer(user.uid, server.id);
            } catch {
              showToast('Could not remove MCP connection from cloud.');
            }
          }
        },
      });
    },
    [user, showToast],
  );

  const handleSavePreferences = useCallback(
    (next: UserPreferences) => {
      setPreferences(next);
      if (user) {
        void saveUserProfile(user.uid, next).catch(() => {
          showToast('Could not sync preferences right now.');
        });
      } else {
        saveGuestPreferences(next);
      }
    },
    [user, showToast],
  );

  const handleClearGuestData = useCallback(() => {
    setConfirmDialog(null);
    clearAllGuestData();
    setConversations([]);
    setMessagesByConversation({});
    setActiveConversationId(null);
    setMcpServers([]);
    setMcpProbeStates({});
    setPreferences(DEFAULT_PREFERENCES);
    showToast('Local guest data cleared.');
  }, [showToast]);

  const isHomeEmpty = activeMessages.length === 0;

  if (!authReady || !supabaseSessionChecked) {
    return (
      <div className="nexora-backdrop flex h-full w-full flex-col items-center justify-center gap-4">
        <NexoraBrandMark size={44} className="opacity-95" />
        <span
          className="text-xs font-medium tracking-[0.26em] text-[#D28B96]"
          style={{ fontFamily: 'var(--font-display)' }}
        >
          NEXORA AI
        </span>
      </div>
    );
  }

  if (!supabaseUser && !user) {
    return (
      <LoginPage
        initialNotice={authNotice}
        onAuthenticated={(nextUser, nextToken) => {
          setAuthNotice(null);
          setSupabaseUser(nextUser);
          setSupabaseAccessToken(nextToken);
          showToast('Signed in to NEXORA AI.');
        }}
      />
    );
  }

  return (
    <div className="nexora-backdrop relative flex h-[100dvh] w-full flex-col overflow-hidden">
      {/* Minimal translucent burgundy glass top header */}
      <header
        aria-hidden={liveOpen}
        className={`nexora-glass-header fixed top-0 left-0 right-0 z-20 flex h-14 items-center justify-between px-3 sm:px-5 pt-[env(safe-area-inset-top)] ${
          liveOpen ? 'invisible pointer-events-none' : ''
        }`}
      >
        <button
          type="button"
          onClick={() => setSidebarOpen(true)}
          aria-label="Open menu"
          aria-expanded={sidebarOpen}
          className="nexora-glass-pill inline-flex h-10 w-10 items-center justify-center rounded-full text-[#F1DDE0] hover:border-[#D28B96]/65 active:scale-[0.95] transition-transform focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D28B96]"
        >
          <Menu className="h-5 w-5" strokeWidth={1.9} />
        </button>

        {!isHomeEmpty ? (
          <button
            type="button"
            onClick={handleNewChat}
            aria-label="New chat"
            className="nexora-glass-pill inline-flex h-10 w-10 items-center justify-center rounded-full text-[#D28B96] hover:text-[#F1DDE0] hover:border-[#D28B96]/65 active:scale-[0.95] transition-transform focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D28B96]"
          >
            <SquarePen className="h-4.5 w-4.5" strokeWidth={1.8} />
          </button>
        ) : (
          <span className="h-10 w-10" aria-hidden="true" />
        )}
      </header>

      {/* Main conversational area */}
      <main
        aria-hidden={liveOpen}
        className={`relative flex min-h-0 flex-1 flex-col ${
          liveOpen ? 'invisible pointer-events-none' : ''
        }`}
      >
        {isHomeEmpty ? (
          <div className="flex flex-1 flex-col items-center justify-center px-6 pt-14 pb-4 text-center">
            <div className="flex flex-col items-center gap-5">
              <NexoraBrandMark
                size={56}
                className="opacity-95 drop-shadow-[0_0_24px_rgba(166,76,97,0.38)]"
              />
              <div className="space-y-2">
                <h1
                  className="text-[clamp(1.65rem,3vw,2.2rem)] font-semibold tracking-[0.14em] text-[#F1DDE0]"
                  style={{ fontFamily: 'var(--font-display)' }}
                >
                  NEXORA AI
                </h1>
                <p className="text-[15px] text-[#D28B96] tracking-wide">
                  How can I help you think today?
                </p>
              </div>
            </div>
          </div>
        ) : (
          <MessageList
            messages={activeMessages}
            onRetry={(id) => void handleRetryMessage(id)}
            onRegenerateText={(id) => void handleRegenerateText(id)}
            onRegenerateImage={(msg) => void handleRegenerateImage(msg)}
            onEditImage={handleEditImage}
            onNotify={showToast}
          />
        )}

        {webSearchEnabled && (
          <div className="flex justify-center pb-1">
            <button
              type="button"
              onClick={() => setWebSearchEnabled(false)}
              className="inline-flex items-center gap-1.5 rounded-full border border-[#A64C61]/60 bg-[#702B40]/65 px-3 py-1 text-[11px] font-medium text-[#F1DDE0] backdrop-blur-md transition hover:bg-[#702B40]"
            >
              <Globe className="h-3 w-3 text-[#D28B96]" />
              <span>Web Search enabled · tap to disable</span>
            </button>
          </div>
        )}

        {/* Floating glass bottom input bar */}
        <ChatInputBar
          value={inputValue}
          onChange={setInputValue}
          onSend={() => void handleSend()}
          onStop={handleStopStreaming}
          onOpenLive={() => setLiveOpen(true)}
          attachments={attachments}
          onAddAttachments={(files) => setAttachments((prev) => [...prev, ...files].slice(0, 4))}
          onRemoveAttachment={(id) => setAttachments((prev) => prev.filter((a) => a.id !== id))}
          isStreaming={isStreaming}
          onAttachmentError={showToast}
          webSearchEnabled={webSearchEnabled}
          onToggleWebSearch={() => setWebSearchEnabled((v) => !v)}
        />

        {/* Quiet ephemeral burgundy glass toast */}
        {toastNotice && (
          <div
            role="status"
            aria-live="polite"
            className="nexora-glass-strong pointer-events-none fixed bottom-24 left-1/2 z-30 -translate-x-1/2 rounded-full px-4 py-2 text-xs font-medium text-[#F1DDE0]"
          >
            {toastNotice}
          </div>
        )}
      </main>

      {/* Slide-out Glass Sidebar (all secondary features live exclusively here) */}
      <Sidebar
        open={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
        activeSection={sidebarSection}
        onSectionChange={setSidebarSection}
        conversations={conversations}
        messagesByConversation={messagesByConversation}
        activeConversationId={activeConversationId}
        onNewChat={handleNewChat}
        onSelectConversation={(id) => void handleSelectConversation(id)}
        onRenameConversation={handleRenameConversation}
        onDeleteConversation={requestDeleteConversation}
        user={user}
        authNotice={authNotice}
        isSigningIn={isSigningIn}
        onSignIn={() => void handleSignIn()}
        onSignOut={() => void handleSignOut()}
        plugins={pluginViews}
        connectingAllPlugins={connectingAllPlugins}
        onConnectPlugin={(id) => void handleConnectPlugin(id)}
        onDisconnectPlugin={handleDisconnectPlugin}
        onRefreshPlugin={handleRefreshPlugin}
        onConnectAllPlugins={() => void handleConnectAllPlugins()}
        mcpServers={mcpServers}
        mcpProbeStates={mcpProbeStates}
        onAddMcpServer={handleAddMcpServer}
        onCheckMcpServer={handleCheckMcpServer}
        onRemoveMcpServer={handleRemoveMcpServer}
        preferences={preferences}
        onSavePreferences={handleSavePreferences}
        onRequestConfirm={setConfirmDialog}
        onClearGuestData={handleClearGuestData}
        supabaseUser={supabaseUser}
        supabaseAccessToken={supabaseAccessToken}
        onSupabaseSessionChange={(nextUser, nextToken) => {
          setSupabaseUser(nextUser);
          setSupabaseAccessToken(nextToken);
        }}
      />

      {/* Dedicated Full-Screen 3D LIVE Voice Experience */}
      <LiveVoiceModal
        open={liveOpen}
        voiceName={preferences.voiceName}
        onClose={() => setLiveOpen(false)}
      />

      {/* Confirmation Dialog Modal */}
      <ConfirmDialog dialog={confirmDialog} onCancel={() => setConfirmDialog(null)} />
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <NexoraApp />
    </ErrorBoundary>
  );
}
