// The login and logout routes only redirect within the Databus: a missing or foreign
// redirectUrl falls back to /, a same-origin one is kept (dbpedia/databus#302).

import { expectStatus } from '../lib/databus.ts';
import type { Http, RequestOptions } from '../lib/http.ts';
import type { Context } from '../lib/types.ts';
import { A } from './account.ts';

/** A host that cannot exist (RFC 2606), so a redirect there never leaves the test. */
const FOREIGN = 'https://smoke-test.invalid/';

const R = {
  loginMissing: 'Login without redirectUrl returns to /',
  loginForeign: 'Login ignores a redirectUrl on another site',
  loginProtocolRelative: 'Login ignores a protocol-relative redirectUrl',
  loginSameOrigin: 'Login keeps a redirectUrl on the Databus',
  logoutMissing: 'Logout without redirectUrl returns to /',
  logoutForeign: 'Logout ignores a redirectUrl on another site',
};

/** Requests path without following the redirect and returns where it points, resolved. */
async function redirectTarget(http: Http, path: string, o: RequestOptions): Promise<string> {
  const res = await http.request('GET', path, { accept: 'text/html', retries: 0, ...o });
  expectStatus(res, [301, 302, 303, 307, 308], `GET ${path}`);
  const location = res.headers.get('location');
  if (!location) throw new Error(`GET ${path}: redirect ${res.status} without Location`);
  return new URL(location, res.url).href;
}

function expectTarget(actual: string, expected: string, what: string): void {
  if (actual !== expected) throw new Error(`${what}: redirected to ${actual}, expected ${expected}`);
}

const withRedirect = (route: string, target: string): string => `${route}?redirectUrl=${encodeURIComponent(target)}`;

async function run({ http, checks }: Pick<Context, 'http' | 'checks'>): Promise<void> {
  checks.setPhase('login');
  const home = new URL('/', http.baseUrl).href;
  const sparql = new URL('/sparql', http.baseUrl).href;
  // Logged in, /app/login redirects straight away instead of starting a new login.
  const session: RequestOptions = { session: true };
  const loggedIn = { dependsOn: [A.login] };
  // Logout is probed without the session cookie, so it does not end the run's login.
  const anonymous: RequestOptions = { session: false };

  await checks.run(R.loginMissing, async () => {
    expectTarget(await redirectTarget(http, '/app/login', session), home, 'GET /app/login');
  }, loggedIn);

  await checks.run(R.loginForeign, async () => {
    const path = withRedirect('/app/login', FOREIGN);
    expectTarget(await redirectTarget(http, path, session), home, `GET ${path}`);
  }, loggedIn);

  await checks.run(R.loginProtocolRelative, async () => {
    const path = withRedirect('/app/login', '//smoke-test.invalid/');
    expectTarget(await redirectTarget(http, path, session), home, `GET ${path}`);
  }, loggedIn);

  await checks.run(R.loginSameOrigin, async () => {
    const path = withRedirect('/app/login', '/sparql');
    expectTarget(await redirectTarget(http, path, session), sparql, `GET ${path}`);
  }, loggedIn);

  await checks.run(R.logoutMissing, async () => {
    expectTarget(await redirectTarget(http, '/app/logout', anonymous), home, 'GET /app/logout');
  });

  await checks.run(R.logoutForeign, async () => {
    const path = withRedirect('/app/logout', FOREIGN);
    expectTarget(await redirectTarget(http, path, anonymous), home, `GET ${path}`);
  });
}

export { run, R };
