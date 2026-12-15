export interface ServerConfig {
  authAvailable: boolean;
  aiConfigured: boolean;
  aiProvider: string | null;
  googleConfigured: boolean;
  storage: 'sqlite';
}

export interface CalendarConnection {
  connected: boolean;
  configured: boolean;
  calendarId: string;
  connectedAt: string | null;
}

export async function apiRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, {
    credentials: 'same-origin',
    ...init,
    headers: { ...(init.body ? { 'content-type': 'application/json' } : {}), ...init.headers },
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof result.error === 'string' ? result.error : `The server request failed (${response.status}).`);
  return result as T;
}
