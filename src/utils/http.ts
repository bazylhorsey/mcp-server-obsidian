/**
 * Minimal JSON-over-HTTP client built on the platform `fetch`.
 */

import { isError } from './errors.js';

export class HttpError extends Error {
  readonly status: number;
  readonly body: string;

  constructor(status: number, statusText: string, body: string) {
    super(`HTTP ${status}${statusText ? ` ${statusText}` : ''}`);
    this.name = 'HttpError';
    this.status = status;
    this.body = body;
  }
}

export interface HttpClientOptions {
  baseUrl: string;
  /** Sent as `Authorization: Bearer <apiKey>`. */
  apiKey?: string;
  timeoutMs?: number;
}

export interface HttpRequestOptions {
  /** JSON-serialised unless `contentType` says otherwise. */
  body?: unknown;
  contentType?: string;
  accept?: string;
  query?: Record<string, string | number | boolean | undefined>;
}

export interface HttpResponse<T = any> {
  status: number;
  data: T;
}

/**
 * Percent-encode a vault path one segment at a time, keeping the slashes.
 */
export function encodePath(vaultPath: string): string {
  return vaultPath
    .split('/')
    .filter((segment) => segment.length > 0)
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

function describeFetchFailure(error: unknown, timeoutMs: number): Error {
  if (isError(error)) {
    if (error.name === 'TimeoutError' || error.name === 'AbortError') {
      return new Error(`Request timed out after ${timeoutMs} ms`);
    }
    // undici reports the real reason (ECONNREFUSED, certificate errors, ...)
    // on `cause`; "fetch failed" alone is useless.
    const cause = (error as { cause?: { code?: string; message?: string } }).cause;
    const detail = cause?.code ?? cause?.message;
    return new Error(detail ? `${error.message}: ${detail}` : error.message);
  }
  return new Error(String(error));
}

export class HttpClient {
  private readonly baseUrl: string;
  private readonly apiKey?: string;
  private readonly timeoutMs: number;

  constructor(options: HttpClientOptions) {
    const parsed = new URL(options.baseUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error(`Unsupported URL scheme "${parsed.protocol}" (expected http or https)`);
    }

    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.apiKey = options.apiKey;
    this.timeoutMs = options.timeoutMs ?? 10_000;
  }

  async request<T = any>(method: string, urlPath: string, options: HttpRequestOptions = {}): Promise<HttpResponse<T>> {
    const url = new URL(`${this.baseUrl}/${urlPath.replace(/^\/+/, '')}`);
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined) {
        url.searchParams.set(key, String(value));
      }
    }

    const headers: Record<string, string> = {
      Accept: options.accept ?? 'application/json, text/plain;q=0.9, */*;q=0.8',
    };
    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }

    let body: string | undefined;
    if (options.body !== undefined) {
      const contentType = options.contentType ?? 'application/json';
      headers['Content-Type'] = contentType;
      body = typeof options.body === 'string' && contentType !== 'application/json'
        ? options.body
        : JSON.stringify(options.body);
    }

    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers,
        body,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      throw describeFetchFailure(error, this.timeoutMs);
    }

    let text: string;
    try {
      text = await response.text();
    } catch (error) {
      throw describeFetchFailure(error, this.timeoutMs);
    }

    if (!response.ok) {
      throw new HttpError(response.status, response.statusText, text.slice(0, 500));
    }

    let data: unknown = text;
    const contentType = response.headers.get('content-type') ?? '';
    if (text.length > 0 && contentType.includes('json')) {
      try {
        data = JSON.parse(text);
      } catch {
        // Mislabelled body: hand back the text.
      }
    } else if (text.length === 0) {
      data = undefined;
    }

    return { status: response.status, data: data as T };
  }

  get<T = any>(urlPath: string, options?: HttpRequestOptions): Promise<HttpResponse<T>> {
    return this.request<T>('GET', urlPath, options);
  }

  post<T = any>(urlPath: string, body?: unknown, options?: HttpRequestOptions): Promise<HttpResponse<T>> {
    return this.request<T>('POST', urlPath, { ...options, body });
  }

  put<T = any>(urlPath: string, body?: unknown, options?: HttpRequestOptions): Promise<HttpResponse<T>> {
    return this.request<T>('PUT', urlPath, { ...options, body });
  }

  delete<T = any>(urlPath: string, options?: HttpRequestOptions): Promise<HttpResponse<T>> {
    return this.request<T>('DELETE', urlPath, options);
  }
}
