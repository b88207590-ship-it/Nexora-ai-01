import type {
  CalendarEventSummary,
  ContactSummary,
  DriveFileSummary,
  GmailSummary,
  TaskItemSummary,
} from '../types';

export class WorkspaceAuthError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

function assertAuthorized(res: Response, serviceName: string): void {
  if (res.status === 401 || res.status === 403) {
    throw new WorkspaceAuthError(
      `Authorization expired or permission was not granted for ${serviceName}.`,
      res.status,
    );
  }
  if (!res.ok) {
    throw new Error(`Unable to read ${serviceName} (HTTP ${res.status}).`);
  }
}

function getHeader(headers: Array<{ name?: string; value?: string }> | undefined, name: string): string {
  if (!headers) return '';
  const match = headers.find((h) => h.name?.toLowerCase() === name.toLowerCase());
  return match?.value || '';
}

export async function fetchRecentGmailMessages(
  accessToken: string,
  maxResults = 6,
): Promise<GmailSummary[]> {
  const listRes = await fetch(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=${encodeURIComponent(String(maxResults))}&labelIds=INBOX`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    },
  );
  assertAuthorized(listRes, 'Gmail');

  const listJson = (await listRes.json()) as { messages?: Array<{ id: string }> };
  const ids = (listJson.messages || []).slice(0, maxResults).map((m) => m.id);
  if (ids.length === 0) return [];

  const details = await Promise.all(
    ids.map(async (id) => {
      const msgRes = await fetch(
        `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(id)}?format=metadata&metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=Date`,
        {
          headers: { Authorization: `Bearer ${accessToken}` },
        },
      );
      if (!msgRes.ok) return null;
      const msgJson = (await msgRes.json()) as {
        id: string;
        snippet?: string;
        payload?: { headers?: Array<{ name?: string; value?: string }> };
      };
      const headers = msgJson.payload?.headers;
      return {
        id: msgJson.id,
        subject: getHeader(headers, 'Subject') || '(No subject)',
        from: getHeader(headers, 'From') || 'Unknown sender',
        date: getHeader(headers, 'Date') || '',
        snippet: msgJson.snippet || '',
      } satisfies GmailSummary;
    }),
  );

  return details.filter((d): d is GmailSummary => d !== null);
}

export interface GmailMessageDetail extends GmailSummary {
  threadId?: string;
  labelIds?: string[];
}

function sanitizeEmailHeader(value: string): string {
  return (value || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 400);
}

function encodeBase64UrlUtf8(raw: string): string {
  const bytes = new TextEncoder().encode(raw);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function buildRfc2822EmailRaw(params: {
  to: string;
  subject: string;
  body: string;
  inReplyTo?: string;
}): string {
  const to = sanitizeEmailHeader(params.to);
  const subject = sanitizeEmailHeader(params.subject || '(No subject)');
  const lines = [
    `To: ${to}`,
    `Subject: ${subject}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
  ];
  if (params.inReplyTo) {
    const cleanReply = sanitizeEmailHeader(params.inReplyTo);
    if (cleanReply) {
      lines.push(`In-Reply-To: ${cleanReply}`);
      lines.push(`References: ${cleanReply}`);
    }
  }
  lines.push('', (params.body || '').trim());
  return encodeBase64UrlUtf8(lines.join('\r\n'));
}

export async function searchGmailMessages(
  accessToken: string,
  query: string,
  maxResults = 8,
): Promise<GmailMessageDetail[]> {
  const qParam = query.trim() ? `&q=${encodeURIComponent(query.trim())}` : '&labelIds=INBOX';
  const listRes = await fetch(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=${encodeURIComponent(String(maxResults))}${qParam}`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    },
  );
  assertAuthorized(listRes, 'Gmail');

  const listJson = (await listRes.json()) as { messages?: Array<{ id: string; threadId?: string }> };
  const items = (listJson.messages || []).slice(0, maxResults);
  if (items.length === 0) return [];

  const details: Array<GmailMessageDetail | null> = await Promise.all(
    items.map(async (item): Promise<GmailMessageDetail | null> => {
      const msgRes = await fetch(
        `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(item.id)}?format=metadata&metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=Date&metadataHeaders=Message-ID`,
        { headers: { Authorization: `Bearer ${accessToken}` } },
      );
      if (!msgRes.ok) return null;
      const msgJson = (await msgRes.json()) as {
        id: string;
        threadId?: string;
        labelIds?: string[];
        snippet?: string;
        payload?: { headers?: Array<{ name?: string; value?: string }> };
      };
      const headers = msgJson.payload?.headers;
      return {
        id: msgJson.id,
        threadId: msgJson.threadId,
        labelIds: msgJson.labelIds || [],
        subject: getHeader(headers, 'Subject') || '(No subject)',
        from: getHeader(headers, 'From') || 'Unknown sender',
        date: getHeader(headers, 'Date') || '',
        snippet: msgJson.snippet || '',
      };
    }),
  );
  return details.filter((d): d is GmailMessageDetail => d !== null);
}

export async function createGmailDraft(
  accessToken: string,
  params: { to: string; subject: string; body: string; threadId?: string; inReplyTo?: string },
): Promise<{ id: string }> {
  const raw = buildRfc2822EmailRaw(params);
  const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/drafts', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      message: {
        raw,
        ...(params.threadId ? { threadId: params.threadId } : {}),
      },
    }),
  });
  assertAuthorized(res, 'Gmail');
  return (await res.json()) as { id: string };
}

export async function sendGmailMessage(
  accessToken: string,
  params: { to: string; subject: string; body: string; threadId?: string; inReplyTo?: string },
): Promise<{ id: string; threadId?: string }> {
  const raw = buildRfc2822EmailRaw(params);
  const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      raw,
      ...(params.threadId ? { threadId: params.threadId } : {}),
    }),
  });
  assertAuthorized(res, 'Gmail');
  return (await res.json()) as { id: string; threadId?: string };
}

export async function modifyGmailMessageLabels(
  accessToken: string,
  messageId: string,
  addLabelIds: string[],
  removeLabelIds: string[],
): Promise<void> {
  const res = await fetch(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(messageId)}/modify`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ addLabelIds, removeLabelIds }),
    },
  );
  assertAuthorized(res, 'Gmail');
}

export async function fetchUpcomingCalendarEvents(
  accessToken: string,
  maxResults = 6,
): Promise<CalendarEventSummary[]> {
  const timeMin = new Date().toISOString();
  const url = `https://www.googleapis.com/calendar/v3/calendars/primary/events?singleEvents=true&orderBy=startTime&timeMin=${encodeURIComponent(timeMin)}&maxResults=${encodeURIComponent(String(maxResults))}`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  assertAuthorized(res, 'Google Calendar');

  const json = (await res.json()) as {
    items?: Array<{
      id: string;
      summary?: string;
      location?: string;
      start?: { dateTime?: string; date?: string };
      end?: { dateTime?: string; date?: string };
    }>;
  };

  return (json.items || []).map((item) => ({
    id: item.id,
    summary: item.summary || '(Untitled event)',
    start: item.start?.dateTime || item.start?.date || '',
    end: item.end?.dateTime || item.end?.date || '',
    location: item.location,
  }));
}

async function fetchDriveByQuery(
  accessToken: string,
  query: string,
  serviceName: string,
  maxResults = 6,
): Promise<DriveFileSummary[]> {
  const url =
    `https://www.googleapis.com/drive/v3/files?pageSize=${encodeURIComponent(String(maxResults))}` +
    `&orderBy=${encodeURIComponent('modifiedTime desc')}` +
    `&fields=${encodeURIComponent('files(id,name,mimeType,modifiedTime,webViewLink)')}` +
    `&q=${encodeURIComponent(query)}`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  assertAuthorized(res, serviceName);

  const json = (await res.json()) as {
    files?: Array<{
      id: string;
      name?: string;
      mimeType?: string;
      modifiedTime?: string;
      webViewLink?: string;
    }>;
  };

  return (json.files || []).map((file) => ({
    id: file.id,
    name: file.name || '(Untitled file)',
    mimeType: file.mimeType || 'application/octet-stream',
    modifiedTime: file.modifiedTime || '',
    webViewLink: file.webViewLink,
  }));
}

export async function fetchRecentDriveFiles(
  accessToken: string,
  maxResults = 6,
): Promise<DriveFileSummary[]> {
  return fetchDriveByQuery(accessToken, 'trashed = false', 'Google Drive', maxResults);
}

export async function fetchRecentGoogleDocs(
  accessToken: string,
  maxResults = 6,
): Promise<DriveFileSummary[]> {
  return fetchDriveByQuery(
    accessToken,
    "mimeType = 'application/vnd.google-apps.document' and trashed = false",
    'Google Docs',
    maxResults,
  );
}

export async function fetchRecentGoogleSheets(
  accessToken: string,
  maxResults = 6,
): Promise<DriveFileSummary[]> {
  return fetchDriveByQuery(
    accessToken,
    "mimeType = 'application/vnd.google-apps.spreadsheet' and trashed = false",
    'Google Sheets',
    maxResults,
  );
}

export async function fetchGoogleTasks(
  accessToken: string,
  maxResults = 6,
): Promise<TaskItemSummary[]> {
  const listsRes = await fetch('https://tasks.googleapis.com/tasks/v1/users/@me/lists?maxResults=5', {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  assertAuthorized(listsRes, 'Google Tasks');

  const listsJson = (await listsRes.json()) as {
    items?: Array<{ id: string; title?: string }>;
  };
  const firstList = listsJson.items?.[0];
  if (!firstList?.id) return [];

  const tasksRes = await fetch(
    `https://tasks.googleapis.com/tasks/v1/lists/${encodeURIComponent(firstList.id)}/tasks?showCompleted=false&maxResults=${encodeURIComponent(String(maxResults))}`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    },
  );
  assertAuthorized(tasksRes, 'Google Tasks');

  const tasksJson = (await tasksRes.json()) as {
    items?: Array<{ id: string; title?: string; status?: string; due?: string }>;
  };

  return (tasksJson.items || [])
    .filter((t) => Boolean(t.title?.trim()))
    .map((t) => ({
      id: t.id,
      title: t.title!.trim(),
      status: t.status || 'needsAction',
      due: t.due,
      listTitle: firstList.title || 'Tasks',
    }));
}

export async function fetchGoogleContacts(
  accessToken: string,
  maxResults = 6,
): Promise<ContactSummary[]> {
  const url =
    `https://people.googleapis.com/v1/people/me/connections?pageSize=${encodeURIComponent(String(maxResults))}` +
    `&personFields=${encodeURIComponent('names,emailAddresses,phoneNumbers')}`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  assertAuthorized(res, 'Google Contacts');

  const json = (await res.json()) as {
    connections?: Array<{
      resourceName?: string;
      names?: Array<{ displayName?: string }>;
      emailAddresses?: Array<{ value?: string }>;
      phoneNumbers?: Array<{ value?: string }>;
    }>;
  };

  return (json.connections || []).map((person, index) => ({
    id: person.resourceName || `contact-${index}`,
    name:
      person.names?.[0]?.displayName ||
      person.emailAddresses?.[0]?.value ||
      person.phoneNumbers?.[0]?.value ||
      'Unnamed contact',
    email: person.emailAddresses?.[0]?.value,
    phone: person.phoneNumbers?.[0]?.value,
  }));
}
