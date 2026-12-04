/** An error answer from the ZirZirCord API (or a network failure, with status 0). */
export class ZirZirApiError extends Error {
  constructor(
    /** HTTP status; 0 when the request never got an answer. */
    readonly status: number,
    /** The API's error code, e.g. `bot_scope`, `rate_limited`, `not_found`. */
    readonly code: string,
    message: string,
    /** Seconds the server asked to wait (429 / 503). */
    readonly retryAfter?: number,
  ) {
    super(message);
    this.name = 'ZirZirApiError';
  }
}

export interface RestOptions {
  apiUrl: string;
  token: string;
  clientId: string;
  /** Retries after 429/503 (honouring Retry-After) and, for GET, after network errors. Default 3. */
  maxRetries?: number;
  /** Longest single wait in ms. Default 60 000. */
  maxRetryDelayMs?: number;
  fetch?: typeof fetch;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Seconds from a Retry-After header (seconds or an HTTP date). */
export function parseRetryAfter(value: string | null, now = Date.now()): number | undefined {
  if (!value) return undefined;
  const n = Number(value);
  if (Number.isFinite(n) && n >= 0) return n;
  const at = Date.parse(value);
  return Number.isNaN(at) ? undefined : Math.max(0, (at - now) / 1000);
}

/** Small REST client: bot auth headers, JSON, typed errors, and polite retries. */
export class RestClient {
  private readonly fetch: typeof fetch;
  constructor(private readonly o: RestOptions) {
    this.fetch = o.fetch ?? globalThis.fetch.bind(globalThis);
  }

  async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const maxRetries = this.o.maxRetries ?? 3;
    const maxDelay = this.o.maxRetryDelayMs ?? 60_000;
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await this.fetch(this.o.apiUrl.replace(/\/$/, '') + path, {
          method,
          headers: {
            authorization: `Bot ${this.o.token}`,
            'x-zz-client': this.o.clientId,
            ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          },
          body: body !== undefined ? JSON.stringify(body) : undefined,
        });
      } catch (err) {
        // Only safe to repeat reads: a write may have reached the server.
        if (method === 'GET' && attempt < maxRetries) {
          await sleep(Math.min(maxDelay, 500 * 2 ** attempt));
          continue;
        }
        throw new ZirZirApiError(0, 'network', err instanceof Error ? err.message : 'Network error');
      }
      if (res.ok) {
        // An empty body is fine (204 or nothing sent); a broken one is an error, never a fake success.
        let text: string;
        try {
          text = await res.text();
        } catch (err) {
          throw new ZirZirApiError(res.status, 'bad_response', `The response was cut off: ${err instanceof Error ? err.message : String(err)}`);
        }
        if (!text.trim()) return {} as T;
        try {
          return JSON.parse(text) as T;
        } catch {
          throw new ZirZirApiError(res.status, 'bad_response', 'The server sent a response that is not valid JSON');
        }
      }
      const data = (await res.json().catch(() => null)) as { error?: string; message?: string } | null;
      const retryAfter = parseRetryAfter(res.headers.get('retry-after'));
      if ((res.status === 429 || res.status === 503) && attempt < maxRetries) {
        const wait = retryAfter !== undefined ? retryAfter * 1000 : 1000 * 2 ** attempt;
        if (wait <= maxDelay) {
          await sleep(wait);
          continue;
        }
      }
      throw new ZirZirApiError(res.status, data?.error ?? `http_${res.status}`, data?.message ?? res.statusText, retryAfter);
    }
  }
}
