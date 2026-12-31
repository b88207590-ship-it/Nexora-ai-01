import { useCallback, useEffect, useState } from 'react';
import {
  Archive,
  Check,
  Mail,
  RefreshCw,
  Reply,
  Search,
  Send,
  Sparkles,
  X,
} from 'lucide-react';
import {
  GMAIL_MODIFY_SCOPE,
  getInMemoryAccessToken,
  hasGrantedScope,
} from '../lib/firebase';
import {
  createGmailDraft,
  modifyGmailMessageLabels,
  searchGmailMessages,
  sendGmailMessage,
  type GmailMessageDetail,
} from '../lib/workspaceApi';

interface SkyGmailCardProps {
  initialQuery?: string;
  initialCompose?: { to?: string; subject?: string; body?: string } | null;
  onStatus?: (message: string) => void;
}

/**
 * Gmail Personal Assistant inside NEXORA SKY.
 * Strictly uses real in-memory Google OAuth access tokens (never stored in localStorage,
 * zero mock emails). Every send, reply, or archive action requires explicit confirmation.
 */
export function SkyGmailCard({ initialQuery = '', initialCompose = null, onStatus }: SkyGmailCardProps) {
  const [token] = useState<string | null>(() => getInMemoryAccessToken());
  const [hasModifyPermission] = useState<boolean>(() =>
    hasGrantedScope(GMAIL_MODIFY_SCOPE),
  );
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState(initialQuery);
  const [messages, setMessages] = useState<GmailMessageDetail[]>([]);
  const [summary, setSummary] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Compose / Reply draft state
  const [composeOpen, setComposeOpen] = useState(Boolean(initialCompose));
  const [draftTo, setDraftTo] = useState(initialCompose?.to || '');
  const [draftSubject, setDraftSubject] = useState(initialCompose?.subject || '');
  const [draftBody, setDraftBody] = useState(initialCompose?.body || '');
  const [replyThreadId, setReplyThreadId] = useState<string | undefined>(undefined);

  // Confirmation gate for mutating Gmail operations
  const [pendingConfirm, setPendingConfirm] = useState<
    | { kind: 'send'; to: string; subject: string; body: string; threadId?: string }
    | { kind: 'archive'; message: GmailMessageDetail }
    | null
  >(null);
  const [busyMutation, setBusyMutation] = useState(false);

  const loadInbox = useCallback(
    async (tok: string, q: string) => {
      setLoading(true);
      setError(null);
      try {
        const list = await searchGmailMessages(tok, q, 6);
        setMessages(list);
        onStatus?.(`Loaded ${list.length} email${list.length === 1 ? '' : 's'} from Gmail.`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to read Gmail.';
        setError(msg);
      } finally {
        setLoading(false);
      }
    },
    [onStatus],
  );

  useEffect(() => {
    if (initialCompose) {
      setComposeOpen(true);
      setDraftTo(initialCompose.to || '');
      setDraftSubject(initialCompose.subject || '');
      setDraftBody(initialCompose.body || '');
      setReplyThreadId(undefined);
    }
  }, [initialCompose]);

  useEffect(() => {
    if (token) {
      void loadInbox(token, initialQuery);
    }
  }, [initialQuery, loadInbox, token]);

  const handleSummarize = async () => {
    if (messages.length === 0) return;
    setLoading(true);
    setError(null);
    try {
      const digest = messages
        .map((m, i) => `${i + 1}. From: ${m.from} | Subject: ${m.subject} | Snippet: ${m.snippet}`)
        .join('\n');
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: `Summarize these important emails briefly in plain English with action items:\n${digest}`,
          history: [],
        }),
      });
      if (!res.ok) throw new Error('Could not summarize emails right now.');
      const data = (await res.json()) as { reply?: string; text?: string };
      setSummary(data.reply || data.text || 'Summary ready.');
      onStatus?.('Summarized your recent Gmail messages.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not summarize emails.');
    } finally {
      setLoading(false);
    }
  };

  const handleSaveDraft = async () => {
    if (!token || !draftTo.trim()) {
      setError('Enter a recipient email address first.');
      return;
    }
    if (!hasModifyPermission) {
      setError('Reconnect Gmail to grant draft, send, and organize permissions.');
      return;
    }
    setBusyMutation(true);
    setError(null);
    try {
      await createGmailDraft(token, {
        to: draftTo.trim(),
        subject: draftSubject.trim() || '(No subject)',
        body: draftBody,
        threadId: replyThreadId,
      });
      onStatus?.(`Draft saved in Gmail for ${draftTo.trim()}.`);
      setSummary(`Draft saved for ${draftTo.trim()}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save draft.');
    } finally {
      setBusyMutation(false);
    }
  };

  const handleConfirmedAction = async () => {
    if (!token || !pendingConfirm) return;
    if (!hasModifyPermission) {
      setError('Reconnect Gmail to grant send and organize permissions.');
      setPendingConfirm(null);
      return;
    }
    setBusyMutation(true);
    setError(null);
    try {
      if (pendingConfirm.kind === 'send') {
        await sendGmailMessage(token, {
          to: pendingConfirm.to,
          subject: pendingConfirm.subject,
          body: pendingConfirm.body,
          threadId: pendingConfirm.threadId,
        });
        onStatus?.(`Email sent to ${pendingConfirm.to}.`);
        setComposeOpen(false);
        setDraftTo('');
        setDraftSubject('');
        setDraftBody('');
        setReplyThreadId(undefined);
      } else {
        await modifyGmailMessageLabels(token, pendingConfirm.message.id, [], ['INBOX']);
        setMessages((prev) => prev.filter((m) => m.id !== pendingConfirm.message.id));
        onStatus?.(`Archived "${pendingConfirm.message.subject}".`);
      }
      setPendingConfirm(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gmail action failed.');
    } finally {
      setBusyMutation(false);
    }
  };

  if (!token) {
    return (
      <div className="nexora-glass-card w-full rounded-2xl p-4 text-left space-y-2.5">
        <div className="flex items-center gap-2 text-[#F1DDE0]">
          <Mail className="h-4 w-4 text-[#D28B96]" />
          <h3 className="text-xs font-semibold tracking-[0.12em]">GMAIL ASSISTANT</h3>
        </div>
        <p className="text-xs leading-relaxed text-[#D28B96]/90">
          Gmail integration requires separate mail authorization. NEXORA AI uses Phone Number + OTP sign-in only, so Google sign-in is disabled.
        </p>
        {error && <p className="text-xs text-[#D28B96]">{error}</p>}
      </div>
    );
  }

  return (
    <div className="nexora-glass-card w-full rounded-2xl p-4 text-left space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-[#F1DDE0]">
          <Mail className="h-4 w-4 text-[#D28B96]" />
          <h3 className="text-xs font-semibold tracking-[0.12em]">GMAIL ASSISTANT</h3>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void handleSummarize()}
            disabled={loading || messages.length === 0}
            className="nexora-glass-pill inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[10px] font-medium text-[#F1DDE0] disabled:opacity-45"
          >
            <Sparkles className="h-3 w-3 text-[#A64C61]" />
            <span>Summarize</span>
          </button>
          <button
            type="button"
            onClick={() => setComposeOpen((v) => !v)}
            className="nexora-glass-pill inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[10px] font-medium text-[#F1DDE0]"
          >
            <Send className="h-3 w-3 text-[#D28B96]" />
            <span>Draft</span>
          </button>
          <button
            type="button"
            aria-label="Refresh Gmail inbox"
            onClick={() => void loadInbox(token, query)}
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-[#D28B96]/25 text-[#D28B96] hover:text-[#F1DDE0]"
          >
            <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {!hasModifyPermission && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#A64C61]/60 bg-[#421B29]/85 px-3 py-2 text-[11px] text-[#F1DDE0]/90">
          <span>Read-only access active.</span>
        </div>
      )}

      {/* Search bar */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void loadInbox(token, query);
        }}
        className="flex items-center gap-1.5"
      >
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#D28B96]/70" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search emails (e.g. from:boss is:unread)"
            className="nexora-input w-full rounded-xl py-1.5 pl-8 pr-2.5 text-xs"
          />
        </div>
        <button
          type="submit"
          className="nexora-accent-button min-h-[30px] rounded-xl px-3 text-[11px] font-medium"
        >
          Search
        </button>
      </form>

      {summary && (
        <div className="rounded-xl border border-[#702B40] bg-[#1D1015]/85 p-2.5 text-xs leading-relaxed text-[#F1DDE0]/95">
          {summary}
        </div>
      )}

      {/* Compose / Reply Panel */}
      {composeOpen && (
        <div className="space-y-2 rounded-xl border border-[#D28B96]/25 bg-[#1D1015]/60 p-3">
          <input
            type="email"
            value={draftTo}
            onChange={(e) => setDraftTo(e.target.value)}
            placeholder="To (recipient@example.com)"
            className="nexora-input w-full rounded-lg px-2.5 py-1.5 text-xs"
          />
          <input
            type="text"
            value={draftSubject}
            onChange={(e) => setDraftSubject(e.target.value)}
            placeholder="Subject"
            className="nexora-input w-full rounded-lg px-2.5 py-1.5 text-xs"
          />
          <textarea
            value={draftBody}
            onChange={(e) => setDraftBody(e.target.value)}
            placeholder="Write your message…"
            rows={3}
            className="nexora-input w-full resize-none rounded-lg px-2.5 py-1.5 text-xs"
          />
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busyMutation}
              onClick={() => void handleSaveDraft()}
              className="nexora-glass-pill flex-1 min-h-[32px] rounded-lg text-[11px] font-medium text-[#F1DDE0] disabled:opacity-50"
            >
              Save Draft
            </button>
            <button
              type="button"
              disabled={busyMutation || !draftTo.trim()}
              onClick={() =>
                setPendingConfirm({
                  kind: 'send',
                  to: draftTo.trim(),
                  subject: draftSubject.trim() || '(No subject)',
                  body: draftBody,
                  threadId: replyThreadId,
                })
              }
              className="nexora-accent-button flex-1 min-h-[32px] rounded-lg text-[11px] font-semibold disabled:opacity-50"
            >
              Review &amp; Send
            </button>
          </div>
        </div>
      )}

      {/* Mandatory confirmation gate */}
      {pendingConfirm && (
        <div className="space-y-2 rounded-xl border border-[#A64C61] bg-[#421B29] p-3">
          <p className="text-xs font-semibold text-[#F1DDE0]">
            {pendingConfirm.kind === 'send'
              ? `Send email to ${pendingConfirm.to}?`
              : `Archive "${pendingConfirm.message.subject}"?`}
          </p>
          {pendingConfirm.kind === 'send' && (
            <p className="text-[11px] text-[#D28B96]/90">
              Subject: {pendingConfirm.subject}
            </p>
          )}
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busyMutation}
              onClick={() => void handleConfirmedAction()}
              className="nexora-accent-button inline-flex flex-1 min-h-[32px] items-center justify-center gap-1 rounded-lg text-[11px] font-semibold"
            >
              <Check className="h-3 w-3" />
              <span>Confirm</span>
            </button>
            <button
              type="button"
              disabled={busyMutation}
              onClick={() => setPendingConfirm(null)}
              className="nexora-glass-pill inline-flex flex-1 min-h-[32px] items-center justify-center gap-1 rounded-lg text-[11px] text-[#F1DDE0]"
            >
              <X className="h-3 w-3" />
              <span>Cancel</span>
            </button>
          </div>
        </div>
      )}

      {/* Real message list */}
      {messages.length === 0 && !loading ? (
        <p className="text-xs text-[#D28B96]/80">No matching emails found.</p>
      ) : (
        <ul className="space-y-1.5 max-h-52 overflow-y-auto nexora-scroll">
          {messages.map((m) => (
            <li
              key={m.id}
              className="rounded-xl border border-[#D28B96]/18 bg-[#1D1015]/55 px-2.5 py-2 space-y-1"
            >
              <div className="flex items-start justify-between gap-2">
                <p className="truncate text-xs font-medium text-[#F1DDE0]">{m.subject}</p>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    aria-label={`Reply to ${m.subject}`}
                    onClick={() => {
                      const matchEmail = m.from.match(/<([^>]+)>/)?.[1] || m.from;
                      setComposeOpen(true);
                      setDraftTo(matchEmail);
                      setDraftSubject(m.subject.startsWith('Re:') ? m.subject : `Re: ${m.subject}`);
                      setDraftBody('');
                      setReplyThreadId(m.threadId);
                    }}
                    className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[#D28B96] hover:bg-[#421B29] hover:text-[#F1DDE0]"
                  >
                    <Reply className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    aria-label={`Archive ${m.subject}`}
                    onClick={() => setPendingConfirm({ kind: 'archive', message: m })}
                    className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[#D28B96] hover:bg-[#421B29] hover:text-[#F1DDE0]"
                  >
                    <Archive className="h-3 w-3" />
                  </button>
                </div>
              </div>
              <p className="truncate text-[10px] text-[#D28B96]/85">{m.from}</p>
              <p className="line-clamp-2 text-[11px] text-[#F1DDE0]/70">{m.snippet}</p>
            </li>
          ))}
        </ul>
      )}

      {error && <p className="text-xs text-[#D28B96]">{error}</p>}
    </div>
  );
}
