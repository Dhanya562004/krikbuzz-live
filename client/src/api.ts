export class ApiError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function apiFetch<T>(
  url: string,
  opts: RequestInit = {},
  token?: string | null
): Promise<T> {
  const headers = new Headers(opts.headers);
  if (opts.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const res = await fetch(url, { ...opts, headers });
  const text = await res.text();
  let data: Record<string, unknown> | null = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }

  if (!res.ok) {
    const code = typeof data?.error === 'string' ? data.error : `HTTP_${res.status}`;
    const msg = typeof data?.message === 'string' ? data.message : `Request failed (${res.status})`;
    throw new ApiError(res.status, code, msg);
  }

  return (data ?? {}) as T;
}
