// Databus-specific helpers shared by the suites: polling, existence checks,
// SPARQL lookups of test resources, account calls and bottom-up deletion.

import { setTimeout as sleep } from 'node:timers/promises';
import type { Http, RequestOptions, Response } from './http.ts';

const DATABUS = 'https://dataid.dbpedia.org/databus#';

export type ResourceType = 'Version' | 'Artifact' | 'Group';
export interface Resource {
  uri: string;
  type: ResourceType;
}

const TYPE_ORDER: Record<ResourceType, number> = { Version: 0, Artifact: 1, Group: 2 };

/** Calls fn until it returns without throwing, or rethrows its last error after timeoutMs. */
async function poll<T>(fn: () => Promise<T>, timeoutMs: number, intervalMs = 2000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      return await fn();
    } catch (err) {
      if (Date.now() + intervalMs > deadline) throw err;
      await sleep(intervalMs);
    }
  }
}

function expectStatus(res: Response, expected: number | number[], what: string): void {
  const allowed = Array.isArray(expected) ? expected : [expected];
  if (!allowed.includes(res.status)) {
    const body = res.text ? `: ${res.text.slice(0, 300).replace(/\s+/g, ' ')}` : '';
    throw new Error(`${what}: expected ${allowed.join(' or ')}, got ${res.status}${body}`);
  }
}

const is2xx = (status: number): boolean => status >= 200 && status < 300;

/** Credentials for a write: the run's API key (default) or the login session. */
export type Credentials = Pick<RequestOptions, 'auth' | 'session'>;
const API_KEY: Credentials = { auth: 'key' };
const SESSION: Credentials = { session: true };

function createDatabus(http: Http) {
  async function getLd(uri: string): Promise<Response> {
    return http.request('GET', uri, { accept: 'application/ld+json' });
  }

  async function exists(uri: string): Promise<boolean> {
    const res = await getLd(uri);
    if (res.status === 200) return true;
    if (res.status === 404) return false;
    throw new Error(`GET <${uri}> answered ${res.status}`);
  }

  async function expectExists(uri: string, expected: boolean): Promise<void> {
    const actual = await exists(uri);
    if (actual !== expected) {
      throw new Error(`<${uri}> ${expected ? 'should exist (200) but returns 404' : 'should be gone (404) but returns 200'}`);
    }
  }

  /** Groups, artifacts and versions under a group, as found by SPARQL. */
  async function resourcesUnder(group: string): Promise<Resource[]> {
    const rows = await http.sparql(`
      PREFIX databus: <${DATABUS}>
      SELECT DISTINCT ?s ?type WHERE {
        {
          GRAPH ?g { ?s databus:group <${group}> ; a ?type . }
        } UNION {
          GRAPH ?g { <${group}> a ?type . }
          BIND(<${group}> AS ?s)
        }
        FILTER(?type IN (databus:Group, databus:Artifact, databus:Version))
      }`);
    return rows.map((r) => ({ uri: r.s, type: r.type.slice(DATABUS.length) as ResourceType }));
  }

  async function versionsOf(artifact: string): Promise<string[]> {
    const rows = await http.sparql(`
      PREFIX databus: <${DATABUS}>
      SELECT DISTINCT ?v WHERE { GRAPH ?g { ?v databus:artifact <${artifact}> ; a databus:Version . } }`);
    return rows.map((r) => r.v).sort();
  }

  /**
   * URIs that Databus search (/api/search, the Lookup index) returns for an account's resources
   * matching query, limited to the group and everything under it.
   */
  async function searchUnder(group: string, publisher: string, query = 'smoke'): Promise<string[]> {
    const res = await http.request('GET', `/api/search?query=${encodeURIComponent(query)}&publisher=${encodeURIComponent(publisher)}`, { accept: 'application/json' });
    expectStatus(res, 200, 'GET /api/search');
    let docs: unknown;
    try {
      docs = res.json().docs;
    } catch (_) {
      throw new Error('GET /api/search: the answer is not JSON');
    }
    if (!Array.isArray(docs)) throw new Error('GET /api/search: the answer has no docs list');
    const ids = docs.flatMap((d: { id?: unknown }) => (Array.isArray(d.id) ? d.id : [d.id])).filter((id): id is string => typeof id === 'string');
    return [...new Set(ids.filter((id) => id === group || id.startsWith(`${group}/`)))].sort();
  }

  /** Groups whose URI starts with the given prefix. */
  async function groupsWithPrefix(prefix: string): Promise<string[]> {
    const rows = await http.sparql(`
      PREFIX databus: <${DATABUS}>
      SELECT DISTINCT ?group WHERE {
        GRAPH ?g { ?group a databus:Group . }
        FILTER(STRSTARTS(STR(?group), "${prefix}"))
      }`);
    return rows.map((r) => r.group);
  }

  async function downloadCount(file: string): Promise<number> {
    const rows = await http.sparql(`
      SELECT (COALESCE(MAX(?c), 0) AS ?count) WHERE {
        OPTIONAL { <${file}> <${DATABUS}downloadCount> ?c }
      }`);
    return Number(rows[0]?.count ?? 0);
  }

  async function del(uri: string, credentials: Credentials = API_KEY): Promise<Response> {
    return http.request('DELETE', uri, credentials);
  }

  const accountCall = (path: string, body: Record<string, string>): Promise<Response> =>
    http.request('POST', path, { ...SESSION, body, accept: 'application/json' });

  const createAccount = (name: string) => accountCall('/api/account/create', { name, label: 'Databus smoke test' });
  const deleteAccount = (name: string) => accountCall('/api/account/delete', { accountName: name });
  const createApiKey = (accountName: string, keyname: string) => accountCall('/api/account/api-key/create', { accountName, keyname });
  const deleteApiKey = (accountName: string, keyname: string) => accountCall('/api/account/api-key/delete', { accountName, keyname });

  /** Smoke-test accounts of the logged-in user, as listed on its settings page /app/user. */
  async function ownedSmokeAccounts(): Promise<string[]> {
    const res = await http.request('GET', '/app/user', { ...SESSION, accept: 'text/html' });
    expectStatus(res, 200, 'GET /app/user');
    // Same shape as ACCOUNT_PATTERN in scope.ts, without anchors, bounded by non-name characters.
    const found = res.raw.matchAll(/(?<![\w.-])smoke-\d{14}-[0-9a-f]{6}(?![\w.-])/g);
    return [...new Set([...found].map((m) => m[0]))];
  }

  /**
   * Deletes everything under a group bottom-up: the known URIs plus whatever SPARQL finds.
   * Polls until SPARQL shows nothing left or timeoutMs passes. Returns the URIs still there.
   */
  async function deleteGroupTree(group: string, known: Resource[], timeoutMs: number, credentials: Credentials = API_KEY): Promise<string[]> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      let found: Resource[] = [];
      try {
        found = await resourcesUnder(group);
      } catch {
        // SPARQL unavailable: still try the known URIs.
      }
      const todo = new Map<string, ResourceType>();
      for (const r of [...known, ...found]) todo.set(r.uri, r.type);
      const ordered = [...todo.entries()].sort((a, b) => TYPE_ORDER[a[1]] - TYPE_ORDER[b[1]]);
      for (const [uri] of ordered) {
        try { await del(uri, credentials); } catch { /* reported through what remains */ }
      }
      let remaining: string[];
      try {
        remaining = (await resourcesUnder(group)).map((r) => r.uri);
      } catch {
        remaining = [...todo.keys()];
      }
      if (remaining.length === 0 || Date.now() > deadline) return remaining;
      await sleep(2000);
    }
  }

  return {
    getLd, exists, expectExists, resourcesUnder, versionsOf, groupsWithPrefix, downloadCount, del, deleteGroupTree,
    createAccount, deleteAccount, createApiKey, deleteApiKey, ownedSmokeAccounts, searchUnder,
  };
}

export type Databus = ReturnType<typeof createDatabus>;

export { createDatabus, poll, expectStatus, is2xx, DATABUS, SESSION };
