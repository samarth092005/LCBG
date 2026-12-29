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
    throw new Error(err.message || `HTTP ${res.status}`);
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
    throw new Error(err.message || `HTTP ${res.status}`);
  }
  return res.json();
}
