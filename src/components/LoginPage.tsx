import { useEffect, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  Check,
  Copy,
  Eye,
  EyeOff,
  Loader2,
  RefreshCw,
  X,
} from 'lucide-react';
import {
  detectEmailTypo,
  getSupabaseAuthProviders,
  isValidEmailFormat,
  signInSupabaseAccount,
  signUpSupabaseAccount,
  type SupabaseSessionUser,
} from '../lib/supabaseSession';
import { NexoraBrandMark } from './NexoraBrandMark';

interface LoginPageProps {
  initialNotice?: string | null;
  onAuthenticated: (user: SupabaseSessionUser, accessToken: string) => void;
}

type LoginStep = 'email' | 'password';
type EmailAuthMode = 'signin' | 'signup';
type LegalSheetType = 'terms' | 'privacy' | null;

function GoogleIcon() {
  return (
    <svg
      viewBox="0 0 48 48"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className="h-[18px] w-[18px] shrink-0"
    >
      <path
        fill="#EA4335"
        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
      />
      <path
        fill="#4285F4"
        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
      />
      <path
        fill="#FBBC05"
        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
      />
      <path
        fill="#34A853"
        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
      />
      <path fill="none" d="M0 0h48v48H0z" />
    </svg>
  );
}

export function LoginPage({ initialNotice = null, onAuthenticated }: LoginPageProps) {
  const [step, setStep] = useState<LoginStep>('email');
  const [authMode, setAuthMode] = useState<EmailAuthMode>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [emailError, setEmailError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [googleEnabled, setGoogleEnabled] = useState<boolean | null>(null);
  const [checkingGoogle, setCheckingGoogle] = useState(false);
  const [redirectingGoogle, setRedirectingGoogle] = useState(false);
  const [googleNotice, setGoogleNotice] = useState<string | null>(initialNotice);
  const [copiedRedirect, setCopiedRedirect] = useState(false);
  const [legalSheet, setLegalSheet] = useState<LegalSheetType>(null);

  const callbackUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/api/supabase/auth/callback`
      : '/api/supabase/auth/callback';

  const typoSuggestion = detectEmailTypo(email);

  useEffect(() => {
    if (initialNotice) {
      setGoogleNotice(initialNotice);
    }
  }, [initialNotice]);

  useEffect(() => {
    let active = true;
    void getSupabaseAuthProviders().then((status) => {
      if (!active) return;
      setGoogleEnabled(status.googleEnabled);
    });
    return () => {
      active = false;
    };
  }, []);

  const checkGoogleProvider = async (showFeedback = false): Promise<boolean> => {
    setCheckingGoogle(true);
    try {
      const status = await getSupabaseAuthProviders();
      setGoogleEnabled(status.googleEnabled);
      if (showFeedback) {
        setGoogleNotice(
          status.googleEnabled
            ? 'Google sign-in is now ON! Tap "Continue with Google" to log in.'
            : 'Google sign-in is still turned OFF in your cloud dashboard (Authentication → Providers → Google).',
        );
      }
      return status.googleEnabled;
    } finally {
      setCheckingGoogle(false);
    }
  };

  const handleEmailContinue = (e: FormEvent) => {
    e.preventDefault();
    setEmailError(null);
    setSubmitError(null);
    setStatusMessage(null);
    const trimmed = email.trim();
    if (!trimmed) {
      setEmailError('Please enter your email address.');
      return;
    }
    if (!isValidEmailFormat(trimmed)) {
      setEmailError('Please enter a valid email address.');
      return;
    }
    setEmail(trimmed);
    setStep('password');
  };

  const handlePasswordSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitError(null);
    setStatusMessage(null);
    const trimmedEmail = email.trim();
    if (!isValidEmailFormat(trimmedEmail)) {
      setStep('email');
      setEmailError('Please enter a valid email address.');
      return;
    }
    if (password.length < 6) {
      setSubmitError('Password must be at least 6 characters.');
      return;
    }

    setSubmitting(true);
    try {
      const res =
        authMode === 'signup'
          ? await signUpSupabaseAccount(trimmedEmail, password)
          : await signInSupabaseAccount(trimmedEmail, password);

      if (res.authenticated && res.user && res.accessToken) {
        onAuthenticated(res.user, res.accessToken);
        return;
      }

      if (res.confirmationRequired) {
        setStatusMessage(
          'Account created! Please check your email inbox to confirm your address, then sign in.',
        );
        setAuthMode('signin');
        setPassword('');
        return;
      }

      setSubmitError(
        res.error ||
          (authMode === 'signup'
            ? 'Could not create your account. Please try again.'
            : 'Incorrect email or password. Please try again.'),
      );
    } catch {
      setSubmitError('Could not connect to the login service. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleGoogleContinue = async () => {
    setGoogleNotice(null);
    setEmailError(null);
    const enabled = googleEnabled ?? (await checkGoogleProvider(false));
    if (!enabled) {
      setGoogleNotice(
        'Google sign-in is turned OFF in your cloud project (Authentication → Providers → Google). Turn it ON and paste the exact Redirect URL below (without any extra letter at the end).',
      );
      return;
    }
    setRedirectingGoogle(true);
    window.location.assign('/api/supabase/auth/oauth/google');
  };

  const handleCopyRedirectUrl = () => {
    void navigator.clipboard?.writeText(callbackUrl).then(() => {
      setCopiedRedirect(true);
      window.setTimeout(() => setCopiedRedirect(false), 1800);
    });
  };

  return (
    <div className="nexora-backdrop relative flex min-h-[100dvh] w-full flex-col justify-between px-5 py-6 text-[#F1DDE0] pt-[max(1.5rem,env(safe-area-inset-top))] pb-[max(1.5rem,env(safe-area-inset-bottom))] overflow-y-auto nexora-scroll">
      {/* Top bar — shows back arrow on step 2 matching layout reference */}
      <div className="flex h-11 items-center">
        {step === 'password' ? (
          <button
            type="button"
            onClick={() => {
              setStep('email');
              setSubmitError(null);
              setStatusMessage(null);
            }}
            aria-label="Back to email"
            className="nexora-glass-pill inline-flex h-10 w-10 items-center justify-center rounded-full text-[#F1DDE0] hover:border-[#D28B96]/70 active:scale-[0.95] transition-transform focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D28B96]"
          >
            <ArrowLeft className="h-5 w-5" strokeWidth={1.9} />
          </button>
        ) : (
          <span className="h-10 w-10" aria-hidden="true" />
        )}
      </div>

      {/* Centered auth card matching screenshot rhythm in official Burgundy + Rose Gold theme */}
      <main className="mx-auto flex w-full max-w-[390px] flex-1 flex-col items-center justify-center py-6">
        <NexoraBrandMark
          size={52}
          className="mb-6 opacity-95 drop-shadow-[0_0_26px_rgba(166,76,97,0.45)]"
        />

        <h1
          className="text-center text-[1.85rem] font-semibold tracking-tight text-[#F1DDE0]"
          style={{ fontFamily: 'var(--font-display)' }}
        >
          Log in or sign up
        </h1>
        <p className="mt-2.5 max-w-[300px] text-center text-[14.5px] leading-relaxed text-[#D28B96]">
          You&rsquo;ll get smarter responses and can save chats, images, and more.
        </p>

        {step === 'email' ? (
          <form onSubmit={handleEmailContinue} noValidate className="mt-8 w-full space-y-4">
            <div className="space-y-1.5">
              <label htmlFor="nexora-login-email" className="sr-only">
                Email address
              </label>
              <input
                id="nexora-login-email"
                type="email"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (emailError) setEmailError(null);
                }}
                placeholder="Email"
                autoComplete="email"
                inputMode="email"
                className="nexora-input h-13 w-full rounded-2xl px-4 text-[15px] shadow-[inset_0_1px_0_rgba(241,221,224,0.08)] transition-colors focus:ring-2 focus:ring-[#A64C61]/45"
              />
              {typoSuggestion && (
                <button
                  type="button"
                  onClick={() => {
                    setEmail(typoSuggestion);
                    setEmailError(null);
                  }}
                  className="px-1 text-left text-xs text-[#D28B96] hover:text-[#F1DDE0] transition-colors"
                >
                  Did you mean <span className="font-semibold underline">{typoSuggestion}</span>?
                </button>
              )}
              {emailError && (
                <p role="alert" className="px-1 text-xs text-[#F1DDE0]">
                  {emailError}
                </p>
              )}
            </div>

            <button
              type="submit"
              className="flex h-13 w-full items-center justify-center rounded-full bg-[#F1DDE0] px-5 text-[15px] font-semibold text-[#1D1015] shadow-[0_10px_28px_rgba(29,16,21,0.52),inset_0_1px_0_rgba(255,255,255,0.65)] hover:bg-[#F7E8EA] active:scale-[0.985] transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D28B96]"
            >
              Continue
            </button>
          </form>
        ) : (
          <form onSubmit={(e) => void handlePasswordSubmit(e)} noValidate className="mt-7 w-full space-y-4">
            <div className="flex items-center justify-between rounded-2xl border border-[#702B40]/75 bg-[#421B29]/40 px-4 py-2.5 text-sm">
              <span className="min-w-0 truncate text-[#F1DDE0]">{email}</span>
              <button
                type="button"
                onClick={() => {
                  setStep('email');
                  setSubmitError(null);
                  setStatusMessage(null);
                }}
                className="ml-3 shrink-0 text-xs font-semibold text-[#D28B96] hover:text-[#F1DDE0] transition-colors"
              >
                Edit
              </button>
            </div>

            <div className="grid grid-cols-2 gap-1 rounded-2xl border border-[#D28B96]/22 bg-[#1D1015]/55 p-1">
              <button
                type="button"
                onClick={() => {
                  setAuthMode('signin');
                  setSubmitError(null);
                }}
                className={`min-h-[36px] rounded-xl text-xs font-semibold transition-all ${
                  authMode === 'signin'
                    ? 'nexora-accent-button'
                    : 'text-[#D28B96] hover:text-[#F1DDE0]'
                }`}
              >
                Sign in
              </button>
              <button
                type="button"
                onClick={() => {
                  setAuthMode('signup');
                  setSubmitError(null);
                }}
                className={`min-h-[36px] rounded-xl text-xs font-semibold transition-all ${
                  authMode === 'signup'
                    ? 'nexora-accent-button'
                    : 'text-[#D28B96] hover:text-[#F1DDE0]'
                }`}
              >
                Create account
              </button>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="nexora-login-password" className="sr-only">
                Password
              </label>
              <div className="relative">
                <input
                  id="nexora-login-password"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (submitError) setSubmitError(null);
                  }}
                  placeholder={authMode === 'signup' ? 'Create password (min. 6 characters)' : 'Password'}
                  autoComplete={authMode === 'signup' ? 'new-password' : 'current-password'}
                  autoFocus
                  className="nexora-input h-13 w-full rounded-2xl pl-4 pr-12 text-[15px] focus:ring-2 focus:ring-[#A64C61]/45"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-2.5 top-1/2 inline-flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full text-[#D28B96] hover:bg-[#702B40]/50 hover:text-[#F1DDE0] transition-colors"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
              {submitError && (
                <p role="alert" className="px-1 text-xs leading-relaxed text-[#F1DDE0]">
                  {submitError}
                </p>
              )}
              {statusMessage && (
                <p role="status" className="px-1 text-xs leading-relaxed text-[#D28B96]">
                  {statusMessage}
                </p>
              )}
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="flex h-13 w-full items-center justify-center gap-2 rounded-full bg-[#F1DDE0] px-5 text-[15px] font-semibold text-[#1D1015] shadow-[0_10px_28px_rgba(29,16,21,0.52),inset_0_1px_0_rgba(255,255,255,0.65)] hover:bg-[#F7E8EA] active:scale-[0.985] disabled:opacity-65 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D28B96]"
            >
              {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
              <span>
                {submitting
                  ? authMode === 'signup'
                    ? 'Creating account…'
                    : 'Signing in…'
                  : authMode === 'signup'
                    ? 'Create account'
                    : 'Sign in'}
              </span>
            </button>
          </form>
        )}

        {/* OR Divider */}
        <div className="my-6 flex w-full items-center gap-3.5" aria-hidden="true">
          <div className="h-px flex-1 bg-[#D28B96]/22" />
          <span className="text-[11px] font-semibold tracking-[0.14em] text-[#D28B96]/85">OR</span>
          <div className="h-px flex-1 bg-[#D28B96]/22" />
        </div>

        {/* Single Google Sign-In button only (no phone or extra providers) */}
        <button
          type="button"
          onClick={() => void handleGoogleContinue()}
          disabled={redirectingGoogle || checkingGoogle}
          className="flex h-13 w-full items-center justify-center gap-3 rounded-full border border-[#D28B96]/36 bg-[#421B29]/48 px-5 text-[15px] font-medium text-[#F1DDE0] backdrop-blur-md shadow-[inset_0_1px_0_rgba(241,221,224,0.14),0_8px_22px_rgba(29,16,21,0.44)] hover:border-[#D28B96]/62 hover:bg-[#702B40]/55 active:scale-[0.985] disabled:opacity-65 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D28B96]"
        >
          {redirectingGoogle || checkingGoogle ? (
            <Loader2 className="h-[18px] w-[18px] animate-spin text-[#D28B96]" />
          ) : (
            <GoogleIcon />
          )}
          <span className="whitespace-nowrap">
            {redirectingGoogle
              ? 'Redirecting to Google…'
              : checkingGoogle
                ? 'Checking Google sign-in…'
                : 'Continue with Google'}
          </span>
        </button>

        {googleNotice && (
          <div className="nexora-glass-card mt-4 w-full space-y-2.5 rounded-2xl p-3.5 text-xs text-[#D28B96]">
            <p className="leading-relaxed">{googleNotice}</p>
            {googleEnabled === false && (
              <div className="space-y-2">
                <div className="flex items-center gap-1.5 rounded-xl border border-[#702B40]/70 bg-[#1D1015]/70 px-2.5 py-2">
                  <span className="min-w-0 flex-1 break-all font-mono text-[10.5px] leading-snug text-[#F1DDE0]/92">
                    {callbackUrl}
                  </span>
                  <button
                    type="button"
                    onClick={handleCopyRedirectUrl}
                    aria-label="Copy redirect URL"
                    className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[#D28B96] hover:bg-[#702B40]/55 hover:text-[#F1DDE0] transition-colors"
                  >
                    {copiedRedirect ? (
                      <Check className="h-3.5 w-3.5 text-[#F1DDE0]" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => void checkGoogleProvider(true)}
                  disabled={checkingGoogle}
                  className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[#F1DDE0] hover:underline disabled:opacity-50"
                >
                  <RefreshCw className={`h-3 w-3 ${checkingGoogle ? 'animate-spin' : ''}`} />
                  <span>{checkingGoogle ? 'Checking…' : 'Recheck Google sign-in'}</span>
                </button>
              </div>
            )}
          </div>
        )}
      </main>

      {/* Bottom Legal Links */}
      <footer className="flex items-center justify-center gap-2.5 pt-2 text-xs text-[#D28B96]/85">
        <button
          type="button"
          onClick={() => setLegalSheet('terms')}
          className="underline decoration-[#D28B96]/40 underline-offset-4 hover:text-[#F1DDE0] transition-colors"
        >
          Terms of Use
        </button>
        <span aria-hidden="true">·</span>
        <button
          type="button"
          onClick={() => setLegalSheet('privacy')}
          className="underline decoration-[#D28B96]/40 underline-offset-4 hover:text-[#F1DDE0] transition-colors"
        >
          Privacy Policy
        </button>
      </footer>

      {/* Compact in-app modal for legal copy */}
      {legalSheet && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={legalSheet === 'terms' ? 'Terms of Use' : 'Privacy Policy'}
          onClick={() => setLegalSheet(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#1D1015]/75 p-5 backdrop-blur-sm"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="nexora-glass-strong w-full max-w-[380px] rounded-3xl p-5 space-y-3"
          >
            <div className="flex items-center justify-between gap-2">
              <h2
                className="text-base font-semibold text-[#F1DDE0]"
                style={{ fontFamily: 'var(--font-display)' }}
              >
                {legalSheet === 'terms' ? 'Terms of Use' : 'Privacy Policy'}
              </h2>
              <button
                type="button"
                onClick={() => setLegalSheet(null)}
                aria-label="Close"
                className="nexora-glass-pill inline-flex h-8 w-8 items-center justify-center rounded-full text-[#D28B96] hover:text-[#F1DDE0]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-xs leading-relaxed text-[#D28B96]">
              {legalSheet === 'terms'
                ? 'By signing in to NEXORA AI, you agree to use conversational, image, and voice features responsibly and review important generated information before acting on it.'
                : 'Your account sign-in, conversations, saved preferences, and generated image history are stored privately inside your cloud project with user-level access control. API keys and backend credentials are never exposed in the browser.'}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
