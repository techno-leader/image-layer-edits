/**
 * The one way client code calls this app's API: JSON in, JSON out, and a
 * named error (with the HTTP status) for anything that is not a 2xx.
 */
export class ApiError extends Error {
  constructor(
    readonly kind: 'http' | 'network',
    message: string,
    readonly status = 0,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface ApiFetchInit extends Omit<RequestInit, 'body' | 'headers'> {
  headers?: Record<string, string>;
  json?: unknown;
  body?: BodyInit;
}

export async function apiFetch<T>(path: string, init: ApiFetchInit = {}): Promise<T> {
  const { json, headers = {}, ...rest } = init;
  let res: Response;
  try {
    res = await fetch(path, {
      ...rest,
      headers: json !== undefined ? { 'Content-Type': 'application/json', ...headers } : headers,
      body: json !== undefined ? JSON.stringify(json) : init.body,
      cache: 'no-store',
    });
  } catch {
    throw new ApiError('network', 'Could not reach the server.');
  }
  const body = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok) throw new ApiError('http', body && body.error ? body.error : `Request failed (HTTP ${res.status})`, res.status);
  return body as T;
}

/** A message for the user: the server's own words when it gave any, else `fallback`. */
export function describeApiError(err: unknown, fallback: string): string {
  if (err instanceof ApiError) return err.message;
  return fallback;
}
