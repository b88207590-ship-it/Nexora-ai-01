import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Cloud, History, Loader2, LogOut } from 'lucide-react';
import {
  detectEmailTypo,
  fetchSupabaseProfileAndHistory,
  signInSupabaseAccount,
  signOutSupabaseAccount,
  signUpSupabaseAccount,
  type SupabaseLoginHistoryItem,
  type SupabaseSessionUser,
} from '../lib/supabaseSession';

interface AccountCloudSectionsProps {
  supabaseUser: SupabaseSessionUser | null;
  supabaseAccessToken: string | null;
  onSupabaseSessionChange: (user: SupabaseSessionUser | null, accessToken: string | null) => void;
}

export function AccountCloudSections({
  supabaseUser,
  supabaseAccessToken,
  onSupabaseSessionChange,
}: AccountCloudSectionsProps) {
  const [authMode, setAuthMode] = useState<'signin' | 'signup'>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [authFeedback, setAuthFeedback] = useState<string | null>(null);

  const [loginHistory, setLoginHistory] = useState<SupabaseLoginHistoryItem[]>([]);
  const [historyMissingTables, setHistoryMissingTables] = useState<string[]>([]);
  const [showHistory, setShowHistory] = useState(false);

  const loadLoginHistory = useCallback(async () => {
    if (!supabaseAccessToken) {
      setLoginHistory([]);
      setHistoryMissingTables([]);
      return;
    }
    const result = await fetchSupabaseProfileAndHistory(supabaseAccessToken);
    setLoginHistory(result.loginHistory);
    setHistoryMissingTables(result.missingTables);
  }, [supabaseAccessToken]);

  useEffect(() => {
    if (supabaseAccessToken) {
      void loadLoginHistory();
    } else {
      setLoginHistory([]);
      setHistoryMissingTables([]);
    }
  }, [supabaseAccessToken, loadLoginHistory]);

  const emailTypoSuggestion = detectEmailTypo(email);

  const handleCloudAuth = async (e: FormEvent) => {
    e.preventDefault();
    const trimmedEmail = email.trim();
    if (!trimmedEmail || !password) {
      setAuthFeedback('Enter your email and password.');
      return;
    }
    if (password.length < 6) {
      setAuthFeedback('Password must be at least 6 characters.');
      return;
    }
    setAuthBusy(true);
    setAuthFeedback(null);
    try {
      const result =
        authMode === 'signin'
          ? await signInSupabaseAccount(trimmedEmail, password)
          : await signUpSupabaseAccount(trimmedEmail, password);
      if (result.authenticated && result.user && result.accessToken) {
        setEmail('');
        setPassword('');
        setAuthFeedback('Cloud account connected and synced.');
        onSupabaseSessionChange(result.user, result.accessToken);
      } else if (result.confirmationRequired) {
        setAuthFeedback(
          result.error || 'Account created. Check your email to confirm, then sign in.',
        );
      } else if (result.error) {
        if (/invalid login credentials/i.test(result.error) && authMode === 'signin') {
          setAuthFeedback(
            emailTypoSuggestion
              ? `Invalid login credentials. Did you mean ${emailTypoSuggestion}?`
              : 'Invalid email or password. If you are new, tap "Create account" above.',
          );
        } else {
          setAuthFeedback(result.error);
        }
      } else {
        setAuthFeedback('Could not sign in with those credentials. Please check and try again.');
      }
    } catch {
      setAuthFeedback('Could not connect right now. Please try again.');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleCloudSignOut = async () => {
    setAuthBusy(true);
    setAuthFeedback(null);
    try {
      await signOutSupabaseAccount(supabaseAccessToken);
      onSupabaseSessionChange(null, null);
      setLoginHistory([]);
      setHistoryMissingTables([]);
      setAuthFeedback('Signed out of cloud sync.');
    } finally {
      setAuthBusy(false);
    }
  };

  return (
    <div className="space-y-4 border-t border-[#D28B96]/20 pt-4">
      <div className="nexora-glass-card rounded-2xl p-3.5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Cloud className="h-4 w-4 shrink-0 text-[#D28B96]" />
            <h3 className="text-xs font-semibold tracking-wide text-[#F1DDE0] truncate">
              NEXORA Cloud Account
            </h3>
          </div>
          <span className="text-[10px] font-medium text-[#D28B96]">
            {supabaseUser ? 'Synced' : 'Optional'}
          </span>
        </div>

        {supabaseUser ? (
          <div className="space-y-2.5">
            <div className="rounded-xl border border-[#702B40]/60 bg-[#1D1015]/50 px-3 py-2">
              <p className="truncate text-xs font-medium text-[#F1DDE0]">
                {supabaseUser.displayName || supabaseUser.email}
              </p>
              {supabaseUser.displayName && (
                <p className="truncate text-[10px] text-[#D28B96]/85">{supabaseUser.email}</p>
              )}
              <p className="mt-1 text-[11px] text-[#D28B96]/85">
                Chats, memories, knowledge, and images sync automatically in the background.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setShowHistory((prev) => !prev);
                if (!showHistory) void loadLoginHistory();
              }}
              className="flex min-h-[32px] w-full items-center justify-between rounded-xl border border-[#702B40]/55 bg-[#1D1015]/35 px-3 text-[11px] font-medium text-[#D28B96] hover:text-[#F1DDE0]"
            >
              <span className="inline-flex items-center gap-1.5">
                <History className="h-3 w-3" />
                <span>Login history ({loginHistory.length})</span>
              </span>
              <span>{showHistory ? 'Hide' : 'View'}</span>
            </button>
            {showHistory && (
              <div className="max-h-36 overflow-y-auto nexora-scroll space-y-1 rounded-xl border border-[#702B40]/50 bg-[#1D1015]/55 p-2 text-[10px]">
                {historyMissingTables.length > 0 ? (
                  <p className="text-[#D28B96]/90 leading-snug">
                    Profile &amp; login history tables are not created yet. Run the latest unified SQL migration to enable full login history logging.
                  </p>
                ) : loginHistory.length === 0 ? (
                  <p className="text-[#D28B96]/80">No login events recorded yet.</p>
                ) : (
                  loginHistory.map((row) => (
                    <div
                      key={row.id}
                      className="flex items-center justify-between gap-2 border-b border-[#702B40]/30 pb-1 last:border-0 last:pb-0"
                    >
                      <span className="capitalize text-[#F1DDE0]/90">
                        {row.event_type.replace('_', ' ')} · {row.auth_method}
                      </span>
                      <span className="shrink-0 text-[#D28B96]/80 tabular-nums">
                        {new Date(row.created_at).toLocaleString([], {
                          month: 'short',
                          day: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                    </div>
                  ))
                )}
              </div>
            )}
            <button
              type="button"
              onClick={() => void handleCloudSignOut()}
              disabled={authBusy}
              className="nexora-glass-pill flex min-h-[36px] w-full items-center justify-center gap-1.5 rounded-full text-xs font-medium text-[#F1DDE0] disabled:opacity-50"
            >
              <LogOut className="h-3.5 w-3.5 text-[#D28B96]" />
              <span>Sign out of cloud sync</span>
            </button>
          </div>
        ) : (
          <form onSubmit={(e) => void handleCloudAuth(e)} className="space-y-2.5">
            <p className="text-[11px] leading-relaxed text-[#D28B96]/90">
              Sign in or create an account. Chats, memories, knowledge, and images sync automatically in the background.
            </p>
            <div className="grid grid-cols-2 gap-1 rounded-xl border border-[#D28B96]/20 bg-[#1D1015]/45 p-0.5">
              {(['signin', 'signup'] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => {
                    setAuthMode(mode);
                    setAuthFeedback(null);
                  }}
                  className={`min-h-[30px] rounded-lg text-[11px] font-medium transition-colors ${
                    authMode === mode
                      ? 'nexora-accent-button font-semibold'
                      : 'text-[#D28B96] hover:text-[#F1DDE0]'
                  }`}
                >
                  {mode === 'signin' ? 'Sign in' : 'Create account'}
                </button>
              ))}
            </div>
            <div className="space-y-1">
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="Email address"
                autoComplete="email"
                className="nexora-input w-full rounded-xl px-3 py-2 text-xs"
              />
              {emailTypoSuggestion && (
                <button
                  type="button"
                  onClick={() => {
                    setEmail(emailTypoSuggestion);
                    setAuthFeedback(null);
                  }}
                  className="text-left text-[10px] text-[#D28B96] hover:text-[#F1DDE0] underline underline-offset-2 px-1"
                >
                  Did you mean {emailTypoSuggestion}? Tap to fix
                </button>
              )}
            </div>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Password (min. 6 characters)"
              autoComplete={authMode === 'signin' ? 'current-password' : 'new-password'}
              className="nexora-input w-full rounded-xl px-3 py-2 text-xs"
            />
            <button
              type="submit"
              disabled={authBusy}
              className="nexora-accent-button flex min-h-[36px] w-full items-center justify-center gap-1.5 rounded-full text-xs font-semibold disabled:opacity-55"
            >
              {authBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>{authMode === 'signin' ? 'Sign in' : 'Create account'}</span>
            </button>
          </form>
        )}

        {authFeedback && <p className="text-[11px] leading-snug text-[#D28B96]">{authFeedback}</p>}
      </div>
    </div>
  );
}
