const API_BASE = import.meta.env.VITE_API_URL || 'http://localhost:3000/api/v1';

function readToken(): string | null {
  try {
    return localStorage.getItem('lcbg_token');
  } catch {
    return null;
  }
}

function authHeaders(userEmail: string): Record<string, string> {
  const hdrs: Record<string, string> = {};
  const token = readToken();
  if (token) hdrs['Authorization'] = `Bearer ${token}`;
  if (userEmail) hdrs['X-Dev-User'] = userEmail;
  return hdrs;
}

function emitApiError(err: { code?: string; rule?: string | null; reason?: string; message?: string }, status: number): Error {
  const reason = err.reason || err.message || `HTTP ${status}`;
  const prefix = err.rule ? `[${err.rule}] ` : '';
  const fullMessage = `${prefix}${reason}`;
  try {
    window.dispatchEvent(new CustomEvent('td:api-error', { detail: { code: err.code || `HTTP_${status}`, rule: err.rule || null, reason: fullMessage, status } }));
  } catch {
    // Ignore in non-browser contexts
  }
  const error = new Error(fullMessage) as Error & { code?: string; rule?: string | null; status?: number };
  error.code = err.code || `HTTP_${status}`;
  error.rule = err.rule || null;
  error.status = status;
  return error;
}

export async function apiFetch<T = any>(path: string, userEmail: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...authHeaders(userEmail),
      ...(init?.headers || {}),
    },
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ message: res.statusText }));
    throw emitApiError(err, res.status);
  }
  return res.json();
}

export async function apiUpload<T = any>(path: string, userEmail: string, formData: FormData): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    method: 'POST',
    headers: authHeaders(userEmail),
    body: formData,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ message: res.statusText }));
    throw emitApiError(err, res.status);
  }
  return res.json();
}
