import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getFirestore,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import {
  DEFAULT_PREFERENCES,
  type ChatMessage,
  type Conversation,
  type GeneratedImagePayload,
  type McpServerConfig,
  type UserPreferences,
} from '../types';
import { createMessagePreview, sanitizeTitle } from '../utils/chatUtils';

const FIRESTORE_DB_ID =
  (firebaseConfig as { firestoreDatabaseId?: string }).firestoreDatabaseId ||
  'ai-studio-1fc652d4-d9b0-4d4a-9524-14b293132bcc';

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app, FIRESTORE_DB_ID);

export const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
export const CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar.events.readonly';
export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.readonly';
export const DOCS_SCOPE = 'https://www.googleapis.com/auth/documents.readonly';
export const SHEETS_SCOPE = 'https://www.googleapis.com/auth/spreadsheets.readonly';
export const TASKS_SCOPE = 'https://www.googleapis.com/auth/tasks.readonly';
export const CONTACTS_SCOPE = 'https://www.googleapis.com/auth/contacts.readonly';

export const ALL_WORKSPACE_SCOPES = [
  GMAIL_SCOPE,
  CALENDAR_SCOPE,
  DRIVE_SCOPE,
  DOCS_SCOPE,
  SHEETS_SCOPE,
  TASKS_SCOPE,
  CONTACTS_SCOPE,
] as const;

// In-memory access token cache — never persisted to localStorage or sessionStorage
let cachedAccessToken: string | null = null;
let grantedScopes: Set<string> = new Set();
let isSigningIn = false;

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: Array<{ providerId?: string | null; email?: string | null }>;
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    operationType,
    path,
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((p) => ({
          providerId: p.providerId,
          email: p.email,
        })) || [],
    },
  };
  console.error('Firestore Error:', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('NEXORA AI cloud storage is currently offline.');
    }
  }
}
void testConnection();

export function getInMemoryAccessToken(): string | null {
  return cachedAccessToken;
}

export function hasGrantedScope(scope: string): boolean {
  return Boolean(cachedAccessToken) && grantedScopes.has(scope);
}

export function clearPluginToken(scope?: string): void {
  if (!scope) {
    cachedAccessToken = null;
    grantedScopes.clear();
    return;
  }
  grantedScopes.delete(scope);
  if (grantedScopes.size === 0) {
    cachedAccessToken = null;
  }
}

export function subscribeAuthState(
  onReady: (user: User | null, token: string | null) => void,
) {
  return onAuthStateChanged(auth, (user) => {
    if (!user) {
      cachedAccessToken = null;
      grantedScopes.clear();
      onReady(null, null);
      return;
    }
    if (!isSigningIn && !cachedAccessToken) {
      onReady(user, null);
      return;
    }
    onReady(user, cachedAccessToken);
  });
}

export async function signInWithGoogle(options?: {
  scopes?: string[];
  includeGmail?: boolean;
  includeCalendar?: boolean;
}): Promise<{ user: User; accessToken: string | null; idToken: string | null; scopes: string[] }> {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  const requestedSet = new Set<string>(options?.scopes || []);
  if (options?.includeGmail) requestedSet.add(GMAIL_SCOPE);
  if (options?.includeCalendar) requestedSet.add(CALENDAR_SCOPE);
  const requested = Array.from(requestedSet);

  for (const scope of requested) {
    provider.addScope(scope);
  }

  try {
    isSigningIn = true;
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (credential?.accessToken) {
      cachedAccessToken = credential.accessToken;
      for (const s of requested) grantedScopes.add(s);
    }
    return {
      user: result.user,
      accessToken: cachedAccessToken,
      idToken: credential?.idToken || null,
      scopes: Array.from(grantedScopes),
    };
  } finally {
    isSigningIn = false;
  }
}

export async function signOutAccount(): Promise<void> {
  cachedAccessToken = null;
  grantedScopes.clear();
  await signOut(auth);
}

function toIsoString(val: unknown): string {
  if (val instanceof Timestamp) return val.toDate().toISOString();
  if (typeof val === 'string') return val;
  return new Date().toISOString();
}

export async function loadUserProfile(userId: string): Promise<UserPreferences | null> {
  const path = `users/${userId}`;
  try {
    const snap = await getDoc(doc(db, 'users', userId));
    if (!snap.exists()) return null;
    const data = snap.data();
    return {
      displayName: typeof data.displayName === 'string' ? data.displayName : DEFAULT_PREFERENCES.displayName,
      responseStyle:
        data.responseStyle === 'concise' || data.responseStyle === 'detailed'
          ? data.responseStyle
          : 'balanced',
      customInstructions: typeof data.customInstructions === 'string' ? data.customInstructions : '',
      voiceName: data.voiceName || DEFAULT_PREFERENCES.voiceName,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export async function saveUserProfile(userId: string, prefs: UserPreferences): Promise<void> {
  const path = `users/${userId}`;
  const ref = doc(db, 'users', userId);
  try {
    const existing = await getDoc(ref);
    const payload = {
      displayName: prefs.displayName.trim().slice(0, 120) || 'NEXORA Member',
      responseStyle: prefs.responseStyle,
      customInstructions: prefs.customInstructions.slice(0, 1000),
      voiceName: prefs.voiceName,
      updatedAt: serverTimestamp(),
    };
    if (!existing.exists()) {
      await setDoc(ref, {
        ownerId: userId,
        ...payload,
        createdAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, payload);
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function listUserConversations(userId: string): Promise<Conversation[]> {
  const path = `users/${userId}/conversations`;
  try {
    const q = query(
      collection(db, 'users', userId, 'conversations'),
      where('ownerId', '==', userId),
      orderBy('updatedAt', 'desc'),
      limit(50),
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        ownerId: String(data.ownerId || userId),
        title: String(data.title || 'New conversation'),
        lastMessagePreview: String(data.lastMessagePreview || ''),
        messageCount: typeof data.messageCount === 'number' ? data.messageCount : 0,
        createdAt: toIsoString(data.createdAt),
        updatedAt: toIsoString(data.updatedAt),
      };
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function createUserConversation(
  userId: string,
  conversation: Conversation,
): Promise<void> {
  const path = `users/${userId}/conversations/${conversation.id}`;
  try {
    await setDoc(doc(db, 'users', userId, 'conversations', conversation.id), {
      ownerId: userId,
      title: sanitizeTitle(conversation.title) || 'New conversation',
      lastMessagePreview: createMessagePreview(conversation.lastMessagePreview),
      messageCount: Math.max(0, Math.floor(conversation.messageCount)),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function renameUserConversation(
  userId: string,
  conversationId: string,
  newTitle: string,
): Promise<void> {
  const path = `users/${userId}/conversations/${conversationId}`;
  try {
    await updateDoc(doc(db, 'users', userId, 'conversations', conversationId), {
      title: sanitizeTitle(newTitle) || 'Untitled conversation',
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function updateUserConversationMeta(
  userId: string,
  conversationId: string,
  meta: { lastMessagePreview: string; messageCount: number; title?: string },
): Promise<void> {
  const path = `users/${userId}/conversations/${conversationId}`;
  try {
    const payload: Record<string, unknown> = {
      lastMessagePreview: createMessagePreview(meta.lastMessagePreview),
      messageCount: Math.max(0, Math.floor(meta.messageCount)),
      updatedAt: serverTimestamp(),
    };
    if (meta.title) {
      payload.title = sanitizeTitle(meta.title);
    }
    await updateDoc(doc(db, 'users', userId, 'conversations', conversationId), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteUserConversation(
  userId: string,
  conversationId: string,
): Promise<void> {
  const convPath = `users/${userId}/conversations/${conversationId}`;
  try {
    const msgQuery = query(
      collection(db, 'users', userId, 'conversations', conversationId, 'messages'),
      where('ownerId', '==', userId),
      where('conversationId', '==', conversationId),
      limit(200),
    );
    const msgSnap = await getDocs(msgQuery);
    const batch = writeBatch(db);
    for (const d of msgSnap.docs) {
      batch.delete(d.ref);
    }
    batch.delete(doc(db, 'users', userId, 'conversations', conversationId));
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, convPath);
  }
}

export async function listConversationMessages(
  userId: string,
  conversationId: string,
): Promise<ChatMessage[]> {
  const path = `users/${userId}/conversations/${conversationId}/messages`;
  try {
    const q = query(
      collection(db, 'users', userId, 'conversations', conversationId, 'messages'),
      where('ownerId', '==', userId),
      where('conversationId', '==', conversationId),
      orderBy('createdAt', 'asc'),
      limit(200),
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        conversationId: String(data.conversationId || conversationId),
        role: data.role === 'assistant' ? 'assistant' : 'user',
        content: String(data.content || ''),
        createdAt: toIsoString(data.createdAt),
      };
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function createConversationMessage(
  userId: string,
  conversationId: string,
  message: ChatMessage,
): Promise<void> {
  const path = `users/${userId}/conversations/${conversationId}/messages/${message.id}`;
  try {
    await setDoc(doc(db, 'users', userId, 'conversations', conversationId, 'messages', message.id), {
      ownerId: userId,
      conversationId,
      role: message.role,
      content: message.content.slice(0, 32000),
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function saveGeneratedImageMetadata(
  userId: string,
  conversationId: string,
  image: GeneratedImagePayload,
): Promise<void> {
  const path = `users/${userId}/conversations/${conversationId}/generatedImages/${image.id}`;
  try {
    await setDoc(
      doc(db, 'users', userId, 'conversations', conversationId, 'generatedImages', image.id),
      {
        ownerId: userId,
        conversationId,
        prompt: image.prompt.slice(0, 4000) || 'Generated image',
        style: image.style,
        aspectRatio: image.aspectRatio,
        mode: image.mode,
        mimeType: image.mimeType,
        createdAt: serverTimestamp(),
      },
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function listUserMcpServers(userId: string): Promise<McpServerConfig[]> {
  const path = `users/${userId}/mcpServers`;
  try {
    const q = query(
      collection(db, 'users', userId, 'mcpServers'),
      where('ownerId', '==', userId),
      orderBy('createdAt', 'desc'),
      limit(30),
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        ownerId: String(data.ownerId || userId),
        name: String(data.name || ''),
        url: String(data.url || ''),
        createdAt: toIsoString(data.createdAt),
        updatedAt: toIsoString(data.updatedAt),
      };
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function createUserMcpServer(userId: string, server: McpServerConfig): Promise<void> {
  const path = `users/${userId}/mcpServers/${server.id}`;
  try {
    await setDoc(doc(db, 'users', userId, 'mcpServers', server.id), {
      ownerId: userId,
      name: server.name.trim().slice(0, 80),
      url: server.url.trim().slice(0, 512),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function deleteUserMcpServer(userId: string, serverId: string): Promise<void> {
  const path = `users/${userId}/mcpServers/${serverId}`;
  try {
    await deleteDoc(doc(db, 'users', userId, 'mcpServers', serverId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function getCurrentIdToken(): Promise<string | null> {
  const current = auth.currentUser;
  if (!current) return null;
  try {
    return await current.getIdToken();
  } catch {
    return null;
  }
}

export async function saveProviderMetadataSnapshot(
  userId: string,
  autoSwitch: boolean,
  providers: Array<{
    id: 'claude' | 'openai' | 'gemini';
    enabled: boolean;
    priority: number;
    model: string;
    spendingLimitUsd: number | null;
    metrics: {
      requestCount: number;
      inputTokens: number;
      outputTokens: number;
      estimatedCostUsd: number;
      health:
        | 'healthy'
        | 'degraded'
        | 'cooldown'
        | 'exhausted'
        | 'invalid_key'
        | 'permission_error'
        | 'unsupported_model'
        | 'unconfigured'
        | 'disabled';
      lastError: string | null;
    };
  }>,
): Promise<void> {
  const batch = writeBatch(db);
  for (const p of providers) {
    batch.set(doc(db, 'users', userId, 'providerConfig', p.id), {
      ownerId: userId,
      providerId: p.id,
      enabled: Boolean(p.enabled),
      priority: Math.max(1, Math.min(20, Math.floor(p.priority))),
      model: p.model.slice(0, 120),
      spendingLimitUsd: p.spendingLimitUsd === null ? -1 : Math.max(0, Math.min(100000, p.spendingLimitUsd)),
      autoSwitch: Boolean(autoSwitch),
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(db, 'users', userId, 'providerUsage', p.id), {
      ownerId: userId,
      providerId: p.id,
      model: p.model.slice(0, 120),
      requestCount: Math.max(0, Math.floor(p.metrics.requestCount)),
      inputTokens: Math.max(0, Math.floor(p.metrics.inputTokens)),
      outputTokens: Math.max(0, Math.floor(p.metrics.outputTokens)),
      estimatedCostUsd: Math.max(0, Math.min(1000000, p.metrics.estimatedCostUsd)),
      health: p.metrics.health,
      lastError: (p.metrics.lastError || '').slice(0, 280),
      updatedAt: serverTimestamp(),
    });
  }
  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `users/${userId}/providerConfig`);
  }
}
