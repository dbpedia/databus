// fetch wrapper: per-request timeout, bounded retries, a cookie jar for the login session,
// a scope guard for every write, and redaction of every secret in whatever ends up in logs or reports.

import { setTimeout as sleep } from 'node:timers/promises';
import type { Scope } from './scope.ts';
import type { Log } from './types.ts';

const READ_METHODS = new Set(['GET', 'HEAD']);
const ACCOUNT_ENDPOINTS = new Set([
  '/api/account/create',
  '/api/account/delete',
  '/api/account/api-key/create',
  '/api/account/api-key/delete',
]);

class HttpError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HttpError';
  }
}

export interface Redactor {
  (text: string): string;
  /** adds a secret; values shorter than 4 characters are ignored */
  add(value: string | undefined): void;
}

/** Secrets can be added while the run goes on (session cookie, API key). */
function createRedactor(initial: string[] = []): Redactor {
  const secrets = new Set<string>();
  const redact = ((text: string): string => {
    let out = String(text);
    for (const value of secrets) out = out.split(value).join('***');
    return out;
  }) as Redactor;
  redact.add = (value) => {
    if (typeof value === 'string' && value.length >= 4) {
      secrets.add(value);
      // URL-encoded forms of the secret can show up in echoed request bodies.
      const encoded = encodeURIComponent(value);
      if (encoded !== value) secrets.add(encoded);
    }
  };
  for (const value of initial) redact.add(value);
  return redact;
}

/**
 * Cookies per host. Path, expiry and domain attributes are ignored: a run is short and only
 * talks to the Databus and its identity provider.
 */
class CookieJar {
  hosts = new Map<string, Map<string, string>>();

  store(url: string, setCookieHeaders: string[]): void {
    const host = new URL(url).host;
    let cookies = this.hosts.get(host);
    if (!cookies) {
      cookies = new Map();
      this.hosts.set(host, cookies);
    }
    for (const header of setCookieHeaders) {
      const [pair, ...attrs] = header.split(';');
      const eq = pair.indexOf('=');
      if (eq <= 0) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      const expired = attrs.some((a) => /^\s*max-age\s*=\s*0\s*$/i.test(a))
        || attrs.some((a) => /^\s*expires\s*=/i.test(a) && Date.parse(a.split('=').slice(1).join('=')) < Date.now());
      if (expired || value === '') cookies.delete(name);
      else cookies.set(name, value);
    }
  }

  header(url: string): string | undefined {
    const cookies = this.hosts.get(new URL(url).host);
    if (!cookies || cookies.size === 0) return undefined;
    return [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  get(url: string, name: string): string | undefined {
    return this.hosts.get(new URL(url).host)?.get(name);
  }

  names(url: string): string[] {
    return [...(this.hosts.get(new URL(url).host)?.keys() || [])];
  }
}

export interface RequestOptions {
  /** 'key' sends the run's API key, 'none' (default) nothing, any other string is sent as the key */
  auth?: 'key' | 'none' | (string & {});
  /** send and store cookies (the login session) */
  session?: boolean;
  /** part of the login flow: not a data write, exempt from the scope guard */
  login?: boolean;
  /** objects are sent as JSON, strings as given */
  body?: unknown;
  accept?: string;
  contentType?: string;
  followRedirects?: boolean;
  /** overrides the default retry count */
  retries?: number;
}

export interface Response {
  url: string;
  status: number;
  headers: Headers;
  /** body as received; only for parsing, never for logs */
  raw: string;
  /** body with secrets redacted */
  text: string;
  json(): any;
}

export interface HttpOptions {
  baseUrl: string;
  scope: Scope;
  /** values to redact from the start (e.g. the password) */
  secrets?: string[];
  timeoutMs?: number;
  /** extra attempts after the first one */
  retries?: number;
  retryDelayMs?: number;
  log?: Log;
}

export type SparqlRow = Record<string, string>;

function createHttp(opts: HttpOptions) {
  const {
    baseUrl, scope, secrets = [],
    timeoutMs = 20000, retries = 2, retryDelayMs = 1000,
    log = () => {},
  } = opts;
  const redact = createRedactor(secrets);
  const jar = new CookieJar();
  let apiKey: string | null = null;

  const pathOf = (url: string): string | null => (url.startsWith(baseUrl) ? url.slice(baseUrl.length).split('?')[0] : null);

  function guard(method: string, url: string, body: unknown, o: RequestOptions): void {
    if (READ_METHODS.has(method)) return;
    const path = pathOf(url);
    if (path === '/sparql') return;
    // Login requests go to the identity provider and the Databus callback; they change no data.
    if (o.login) return;
    if (path === '/api/publish') return scope.assertPublishable(body);
    if (path !== null && ACCOUNT_ENDPOINTS.has(path)) {
      const fields = (typeof body === 'object' && body !== null ? body : {}) as { accountName?: string; name?: string };
      return scope.assertAccount(fields.accountName ?? fields.name ?? '');
    }
    scope.assertWritable(url);
  }

  async function request(method: string, pathOrUrl: string, o: RequestOptions = {}): Promise<Response> {
    const url = /^https?:\/\//.test(pathOrUrl) ? pathOrUrl : baseUrl + pathOrUrl;
    guard(method, url, o.body, o);

    const headers: Record<string, string> = {};
    if (o.accept) headers.accept = o.accept;
    const auth = o.auth || 'none';
    if (auth === 'key') {
      if (!apiKey) throw new HttpError('no API key available yet');
      headers['x-api-key'] = apiKey;
    } else if (auth !== 'none') {
      headers['x-api-key'] = auth;
    }
    if (o.session) {
      const cookie = jar.header(url);
      if (cookie) headers.cookie = cookie;
    }

    let body: string | undefined;
    if (o.body !== undefined) {
      body = typeof o.body === 'string' ? o.body : JSON.stringify(o.body);
      headers['content-type'] = o.contentType || (typeof o.body === 'string' ? 'text/plain' : 'application/json');
    }

    const attempts = (o.retries ?? retries) + 1;
    let lastError: Error = new HttpError(`${method} ${url} was not sent`);
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (attempt > 0) await sleep(retryDelayMs * attempt);
      try {
        const res = await fetch(url, {
          method,
          headers,
          body,
          redirect: o.followRedirects ? 'follow' : 'manual',
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (o.session) jar.store(url, res.headers.getSetCookie());
        const text = method === 'HEAD' ? '' : await res.text();
        const response: Response = {
          url,
          status: res.status,
          headers: res.headers,
          raw: text,
          text: redact(text),
          json: () => JSON.parse(text),
        };
        if (res.status >= 500 && attempt < attempts - 1) {
          lastError = new HttpError(`${method} ${url} answered ${res.status}`);
          log(redact(`       retry ${attempt + 1}/${attempts - 1}: ${method} ${url} answered ${res.status}`));
          continue;
        }
        return response;
      } catch (err) {
        // undici wraps the socket error: fetch failed -> cause (or cause.errors[] for several addresses)
        const e = err as Error & { cause?: { code?: string; message?: string; errors?: { code?: string }[] } };
        const cause = e.cause?.code || e.cause?.errors?.[0]?.code || e.cause?.message;
        const reason = e.name === 'TimeoutError' ? `timed out after ${timeoutMs}ms` : (cause || e.message);
        lastError = new HttpError(redact(`${method} ${url} failed: ${reason}`));
        if (attempt < attempts - 1) log(`       retry ${attempt + 1}/${attempts - 1}: ${lastError.message}`);
      }
    }
    throw lastError;
  }

  /** SELECT returns rows of plain values, ASK returns the boolean. */
  async function sparql(query: string): Promise<SparqlRow[]> {
    const res = await request('POST', `${baseUrl}/sparql`, {
      body: new URLSearchParams({ query }).toString(),
      contentType: 'application/x-www-form-urlencoded',
      accept: 'application/sparql-results+json',
    });
    if (res.status !== 200) {
      throw new HttpError(`SPARQL query answered ${res.status}: ${res.text.slice(0, 300).replace(/\s+/g, ' ')}`);
    }
    const data = res.json() as { results: { bindings: Record<string, { value: string }>[] } };
    return data.results.bindings.map((row) =>
      Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v.value])));
  }

  return {
    request,
    sparql,
    redact,
    jar,
    baseUrl,
    setApiKey(key: string): void {
      redact.add(key);
      apiKey = key;
    },
    get apiKey(): string | null {
      return apiKey;
    },
  };
}

export type Http = ReturnType<typeof createHttp>;

export { createHttp, createRedactor, CookieJar, HttpError };
