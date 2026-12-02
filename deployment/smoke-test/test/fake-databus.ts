// A fake Databus plus a fake Keycloak on one stub server, enough for the login, account, API key,
// publish and cleanup paths. SPARQL always answers "nothing found".

import type { IncomingMessage } from 'node:http';
import { startStub, emptySparql } from './stub-server.ts';
import type { Stub, StubReply } from './stub-server.ts';

const REALM = '/realms/dbpedia';

function cookies(req: IncomingMessage): Record<string, string> {
  return Object.fromEntries((req.headers.cookie || '').split(';').map((c) => c.trim().split('=')).filter((p) => p[0]));
}

export interface FakeOptions {
  password?: string;
  mode?: 'form_post' | 'code';
  /** false: the provider shows a page without a login form */
  loginForm?: boolean;
  /** false: the callback sets no session cookie */
  sessionCookie?: boolean;
  /** accounts the user already owns (listed on /app/user) */
  ownedAccounts?: string[];
  /** accounts listed but owned by someone else */
  foreignAccounts?: string[];
  /** answer valid publishes with this status (default 200) */
  publishStatus?: number;
  publishDelayMs?: number;
  /** true: login and logout redirect to any redirectUrl, like the Databus before #302 */
  openRedirect?: boolean;
}

export interface FakeDatabus extends Stub {
  password: string;
  state: {
    accounts: Set<string>;
    foreign: Set<string>;
    keys: Map<string, { accountName: string; keyname: string }>;
    /** "METHOD path (credential)" of every data request, in order */
    log: string[];
  };
}

async function startFakeDatabus(o: FakeOptions = {}): Promise<FakeDatabus> {
  const password = o.password ?? 'correct horse';
  const mode = o.mode ?? 'form_post';
  const state: FakeDatabus['state'] = {
    accounts: new Set(o.ownedAccounts || []),
    foreign: new Set(o.foreignAccounts || []),
    keys: new Map(),
    log: [],
  };
  let base = '';

  const sessionOf = (req: IncomingMessage): boolean => cookies(req).appSession === 'session-cookie-value-123';
  const credential = (req: IncomingMessage): string => (req.headers['x-api-key'] ? 'key' : sessionOf(req) ? 'session' : 'none');
  const json = (body: string): Record<string, string> => JSON.parse(body || '{}');
  const record = (req: IncomingMessage): number => state.log.push(`${req.method} ${(req.url ?? '').split('?')[0]} (${credential(req)})`);

  /** The Databus's redirectUrl handling: same-origin targets only, / otherwise (or anything with openRedirect). */
  const redirectTo = (req: IncomingMessage): string => {
    const target = new URL(req.url ?? '', base).searchParams.get('redirectUrl');
    if (o.openRedirect) return target ?? 'undefined';
    if (target === null) return '/';
    if (target.startsWith('/') && !target.startsWith('//') && !target.includes('\\')) return target;
    try {
      return new URL(target).origin === new URL(base).origin ? target : '/';
    } catch {
      return '/';
    }
  };

  const loginPage = (error?: string): StubReply => ({
    headers: { 'content-type': 'text/html' },
    body: `<html><head><title>Sign in to DBpedia</title></head><body>
      ${error ? `<span id="input-error" class="pf-c-form__helper-text">${error}</span>` : ''}
      <form id="kc-form-login" action="${base}${REALM}/login-actions/authenticate?session_code=abc&amp;execution=xyz" method="post">
        <input id="username" name="username" type="text"><input id="password" name="password" type="password">
        <input type="hidden" id="id-hidden-input" name="credentialId" value="">
        <input type="submit" value="Sign In">
      </form></body></html>`,
  });

  const stub = await startStub({
    'GET /res/context.jsonld': () => ({ body: '{"@context":{}}' }),
    'POST /sparql': () => emptySparql(),

    // Databus login route -> provider
    'GET /app/login': (req) => (sessionOf(req)
      // Like the Databus: once logged in, /app/login redirects to its redirectUrl if that is safe, else to /.
      ? { status: 302, headers: { location: redirectTo(req) } }
      : {
      status: 302,
      headers: { location: `${base}${REALM}/protocol/openid-connect/auth?client_id=databus-dev&response_mode=${mode}`, 'set-cookie': 'auth_verification=tx-1; Path=/; HttpOnly' },
    }),
    [`GET ${REALM}/protocol/openid-connect/auth`]: () => (o.loginForm === false
      ? { headers: { 'content-type': 'text/html' }, body: '<html><head><title>Update password</title></head><body><h1 id="kc-page-title">Update password</h1></body></html>' }
      : { ...loginPage(), headers: { 'content-type': 'text/html', 'set-cookie': 'KC_RESTART=kc-1; Path=/realms/dbpedia/' } }),
    [`POST ${REALM}/login-actions/authenticate`]: (req, body) => {
      const form = new URLSearchParams(body);
      if (!cookies(req).KC_RESTART || (req.url ?? '').indexOf('execution=xyz') < 0) return { status: 400, body: 'bad form' };
      if (form.get('password') !== password) return loginPage('Invalid username or password.');
      if (mode === 'code') return { status: 302, headers: { location: `${base}/app/callback?code=c-1&state=s-1` } };
      return {
        headers: { 'content-type': 'text/html' },
        body: `<html><body onload="document.forms[0].submit()"><form method="post" action="${base}/app/callback">
          <input type="hidden" name="id_token" value="tok.en.value"/><input type="hidden" name="state" value="s-1"/>
          </form></body></html>`,
      };
    },
    'GET /app/callback': (req) => callback(req, new URL(req.url ?? '', base).searchParams.get('code') === 'c-1'),
    'POST /app/callback': (req, body) => callback(req, new URLSearchParams(body).get('id_token') === 'tok.en.value'),

    'GET /app/logout': (req) => ({ status: 302, headers: { location: redirectTo(req) } }),

    'GET /app/user': (req) => (sessionOf(req)
      ? { headers: { 'content-type': 'text/html' }, body: `<ul>${[...state.accounts, ...state.foreign].map((a) => `<li>${a}</li>`).join('')}</ul>` }
      : { status: 302, headers: { location: '/app/login' } }),

    'POST /api/account/create': (req, body) => {
      record(req);
      if (!sessionOf(req)) return { status: 401, body: 'Unauthorized' };
      const { name } = json(body);
      if (state.accounts.has(name) || state.foreign.has(name)) return { status: 403, body: 'taken' };
      state.accounts.add(name);
      return { body: 'Account created.' };
    },
    'POST /api/account/delete': (req, body) => {
      record(req);
      if (!sessionOf(req)) return { status: 401 };
      const { accountName } = json(body);
      if (state.foreign.has(accountName)) return { status: 401, body: 'Account not owned.' };
      if (!state.accounts.delete(accountName)) return { status: 404 };
      return { body: 'Account deleted.' };
    },
    'POST /api/account/api-key/create': (req, body) => {
      record(req);
      if (!sessionOf(req)) return { status: 401 };
      const { accountName, keyname } = json(body);
      const apikey = `api-key-${state.keys.size + 1}-secret-value`;
      state.keys.set(apikey, { accountName, keyname });
      return { headers: { 'content-type': 'application/json' }, body: { keyname, apikey } };
    },
    'POST /api/account/api-key/delete': (req, body) => {
      record(req);
      if (!sessionOf(req)) return { status: 401 };
      const { accountName, keyname } = json(body);
      for (const [k, v] of state.keys) if (v.accountName === accountName && v.keyname === keyname) state.keys.delete(k);
      return {};
    },
    'POST /api/publish': (req) => {
      record(req);
      if (!state.keys.has(String(req.headers['x-api-key']))) return { status: 401, body: 'Unauthorized' };
      const status = o.publishStatus ?? 200;
      return {
        status,
        delayMs: o.publishDelayMs,
        headers: { 'content-type': 'application/json' },
        body: status === 200 ? { log: [] } : { log: [{ msg: 'SHACL validation error' }] },
      };
    },
    'DELETE *': (req) => {
      record(req);
      if (credential(req) === 'none') return { status: 401 };
      return { status: 204 };
    },
    'GET *': (req) => {
      const path = (req.url ?? '/').split('?')[0];
      const segments = path.split('/').filter(Boolean);
      if (segments.length === 1 && (req.headers.accept || '').includes('ld+json')) {
        return state.accounts.has(segments[0]) || state.foreign.has(segments[0]) ? { body: '{}' } : { status: 404 };
      }
      if (segments.length > 1) return { status: 404 };
      return { headers: { 'content-type': 'text/html' }, body: '<html>page</html>' };
    },
  });
  base = stub.url;

  function callback(req: IncomingMessage, valid: boolean): StubReply {
    if (!valid || cookies(req).auth_verification !== 'tx-1') return { status: 400, body: 'checks.state argument is missing' };
    const headers: Record<string, string> = { location: '/app/login' };
    if (o.sessionCookie !== false) headers['set-cookie'] = 'appSession=session-cookie-value-123; Path=/; HttpOnly';
    return { status: 302, headers };
  }

  return { ...stub, state, password };
}

export { startFakeDatabus };
