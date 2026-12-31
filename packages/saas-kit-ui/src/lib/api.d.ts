export interface ApiFetchOptions {
  apiUrl?: string;
  token?: string | null;
  method?: string;
  body?: unknown;
  fetcher?: typeof fetch;
  onUnauthorized?: () => void;
}
export class ApiError extends Error {
  constructor(message: string, options?: { status?: number; data?: unknown; error?: unknown });
  status?: number;
  data?: unknown;
  error?: unknown;
}
/** Which token is the open session's: a late 401 for the previous person must not sign the next one out. */
export function createTokenGuard(): { open(token: string | null | undefined): void; close(): void; isCurrent(token: string | null | undefined): boolean };
export function apiFetch<T = unknown>(path: string, options?: ApiFetchOptions): Promise<T>;
