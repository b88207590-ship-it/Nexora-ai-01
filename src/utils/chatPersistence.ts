export type ChatPersistenceMode = 'guest' | 'firebase' | 'supabase' | 'dual';

export interface ChatPersistenceAuthInput {
  hasFirebaseUser: boolean;
  hasSupabaseUser: boolean;
  hasSupabaseToken: boolean;
}

export interface ChatPersistencePlan {
  mode: ChatPersistenceMode;
  /** Write conversations/messages to browser localStorage (strictly guest-only). */
  useLocalStorage: boolean;
  /** Write client-side records to Firebase Firestore. */
  useFirebase: boolean;
  /** Use Supabase PostgreSQL as a cloud conversation store. */
  useSupabase: boolean;
  /** Primary conversation store used when loading messages for a selected chat. */
  primaryReadStore: 'guest' | 'firebase' | 'supabase';
}

/**
 * Single source of truth preventing split or duplicate localStorage writes
 * when a user is signed in via Supabase Auth, Firebase Auth, or both.
 */
export function resolveChatPersistencePlan(input: ChatPersistenceAuthInput): ChatPersistencePlan {
  const hasFirebase = Boolean(input.hasFirebaseUser);
  const hasSupabase = Boolean(input.hasSupabaseUser && input.hasSupabaseToken);

  if (hasFirebase && hasSupabase) {
    return {
      mode: 'dual',
      useLocalStorage: false,
      useFirebase: true,
      useSupabase: true,
      primaryReadStore: 'firebase',
    };
  }

  if (hasSupabase) {
    return {
      mode: 'supabase',
      useLocalStorage: false,
      useFirebase: false,
      useSupabase: true,
      primaryReadStore: 'supabase',
    };
  }

  if (hasFirebase) {
    return {
      mode: 'firebase',
      useLocalStorage: false,
      useFirebase: true,
      useSupabase: false,
      primaryReadStore: 'firebase',
    };
  }

  return {
    mode: 'guest',
    useLocalStorage: true,
    useFirebase: false,
    useSupabase: false,
    primaryReadStore: 'guest',
  };
}
