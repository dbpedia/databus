import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { createHttp } from '../lib/http.ts';
import type { Http } from '../lib/http.ts';
import { Scope } from '../lib/scope.ts';
import { login, LoginError, parseForms } from '../lib/login.ts';
import type { Report } from '../lib/report.ts';
import * as account from '../suites/account.ts';
import { sweepStale } from '../suites/cleanup.ts';
import { main } from '../run.ts';
import { startFakeDatabus } from './fake-databus.ts';
import type { FakeDatabus } from './fake-databus.ts';
import { testContext } from './helpers.ts';

const USER = 'databus-smoke-test';

function httpFor(fake: FakeDatabus): Http {
  return createHttp({ baseUrl: fake.url, scope: new Scope(fake.url), secrets: [fake.password], retries: 0 });
}

const isLoginError = (step: string, message: RegExp) => (e: unknown): boolean =>
  e instanceof LoginError && e.step === step && message.test(e.message);

test('login: form_post callback yields a session', async () => {
  const fake = await startFakeDatabus({ mode: 'form_post' });
  try {
    const http = httpFor(fake);
    await login(http, { username: USER, password: fake.password });
    assert.equal(http.jar.get(fake.url, 'appSession'), 'session-cookie-value-123');
    assert.equal(http.redact('x session-cookie-value-123 y'), 'x *** y');
    const posted = fake.requests.find((r) => r.url.startsWith('/realms/dbpedia/login-actions/authenticate'));
    assert.ok(posted);
    const form = new URLSearchParams(posted.body);
    assert.equal(form.get('username'), USER);
    assert.equal(form.has('credentialId'), true, 'hidden fields are kept');
    assert.match(posted.url, /session_code=abc&execution=xyz/, 'HTML entities in the action are decoded');
    // Like the web UI: login sends the Databus home page as redirectUrl.
    const start = fake.requests.find((r) => r.url.startsWith('/app/login'));
    assert.equal(new URL(start?.url ?? '', fake.url).searchParams.get('redirectUrl'), `${fake.url}/`);
    assert.ok(!fake.requests.some((r) => r.url === '/app/undefined'));
  } finally {
    await fake.close();
  }
});

test('login: code redirect callback yields a session', async () => {
  const fake = await startFakeDatabus({ mode: 'code' });
  try {
    const http = httpFor(fake);
    await login(http, { username: USER, password: fake.password });
    assert.ok(http.jar.get(fake.url, 'appSession'));
  } finally {
    await fake.close();
  }
});

test('login: wrong password reports Keycloak\'s message and is tried once', async () => {
  const fake = await startFakeDatabus();
  try {
    await assert.rejects(login(httpFor(fake), { username: USER, password: 'wrong-password' }),
      (e) => isLoginError('credentials', /Invalid username or password/)(e) && !(e as Error).message.includes('wrong-password'));
    assert.equal(fake.requests.filter((r) => r.url.includes('login-actions')).length, 1);
  } finally {
    await fake.close();
  }
});

test('login: page without a login form, and a callback without session cookie', async () => {
  const noForm = await startFakeDatabus({ loginForm: false });
  try {
    await assert.rejects(login(httpFor(noForm), { username: USER, password: noForm.password }),
      isLoginError('login form', /Update password/));
  } finally {
    await noForm.close();
  }
  const noSession = await startFakeDatabus({ sessionCookie: false });
  try {
    await assert.rejects(login(httpFor(noSession), { username: USER, password: noSession.password }),
      isLoginError('session', /no session cookie/));
  } finally {
    await noSession.close();
  }
});

test('parseForms reads action, ids and inputs', () => {
  const [form] = parseForms(`<form id='f' action="/a?x=1&amp;y=2" method="POST"><input name=a type=hidden value="1&quot;"><input name="b"></form>`);
  assert.equal(form.id, 'f');
  assert.equal(form.action, '/a?x=1&y=2');
  assert.equal(form.method, 'post');
  assert.deepEqual(form.inputs, [{ name: 'a', type: 'hidden', value: '1"' }, { name: 'b', type: 'text', value: '' }]);
});

function envFor(fake: FakeDatabus, extra: Record<string, string> = {}): Record<string, string> {
  return {
    SMOKE_TEST_BASE_URL: fake.url,
    SMOKE_TEST_USERNAME: USER,
    SMOKE_TEST_PASSWORD: fake.password,
    SMOKE_TEST_REPORT_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-login-')),
    SMOKE_TEST_INDEX_TIMEOUT: '0',
    SMOKE_TEST_RETRIES: '0',
    ...extra,
  };
}

const readReport = (env: Record<string, string>): Report =>
  JSON.parse(fs.readFileSync(path.join(env.SMOKE_TEST_REPORT_DIR, 'report.json'), 'utf8'));

test('run: login, account and key, publish, then cleanup with the session after a forced failure', async () => {
  const fake = await startFakeDatabus();
  const lines: string[] = [];
  const env = envFor(fake, { SMOKE_TEST_FAIL_AFTER: 'publish' });
  try {
    const code = await main(env, [], { log: (l) => lines.push(l), signals: false });
    assert.equal(code, 1);
    const report = readReport(env);
    const status = Object.fromEntries(report.checks.map((c) => [c.name, c.status]));
    for (const name of [account.A.login, account.A.createWithoutLogin, account.A.createAccount, account.A.createKey,
      'Publish group with artifact A version 1.0.0', 'Cleanup removed all test resources']) {
      assert.equal(status[name], 'PASS', name);
    }
    assert.equal(fake.state.accounts.size, 0, 'the run account is gone');
    assert.equal(fake.state.keys.size, 0, 'the key is gone');

    const log = fake.state.log;
    const createdAt = log.findIndex((l) => l.startsWith('POST /api/account/create (session)'));
    assert.equal(log[createdAt - 1], 'POST /api/account/create (none)', 'creation without login is probed first');
    const tail = log.slice(log.findIndex((l) => l.startsWith('POST /api/account/api-key/delete')));
    assert.equal(tail[0], 'POST /api/account/api-key/delete (session)');
    assert.ok(tail.slice(1, -1).every((l) => l.startsWith('DELETE ') && l.endsWith('(session)')), tail.join('\n'));
    assert.equal(tail.at(-1), 'POST /api/account/delete (session)', 'account is deleted after its resources');

    const written = fs.readFileSync(path.join(env.SMOKE_TEST_REPORT_DIR, 'report.md'), 'utf8') + JSON.stringify(report) + lines.join('\n');
    for (const secret of [fake.password, 'session-cookie-value-123', 'api-key-1-secret-value']) {
      assert.ok(!written.includes(secret), `${secret} leaked`);
    }
  } finally {
    await fake.close();
  }
});

test('run: failed login skips the account and lifecycle but still checks the UI', async () => {
  const fake = await startFakeDatabus();
  const env = envFor(fake, { SMOKE_TEST_PASSWORD: 'not-the-password' });
  try {
    const code = await main(env, [], { log: () => {}, signals: false });
    assert.equal(code, 1);
    const byName = Object.fromEntries(readReport(env).checks.map((c) => [c.name, c]));
    assert.equal(byName[account.A.login].status, 'FAIL');
    assert.equal(byName['Page / renders HTML'].status, 'PASS');
    for (const name of [account.A.createAccount, account.A.createKey, 'Publish group with artifact A version 1.0.0', account.A.deleteAccount]) {
      assert.equal(byName[name]?.status ?? 'SKIPPED', 'SKIPPED', name);
    }
    assert.equal(byName['Cleanup removed all test resources'], undefined, 'nothing was created, nothing to clean');
    assert.equal(fake.state.log.filter((l) => l.includes('(session)')).length, 0);
  } finally {
    await fake.close();
  }
});

test('tear-down: revoked key gets 401, then the account is deleted', async () => {
  const fake = await startFakeDatabus();
  try {
    const ctx = testContext(fake.url, { config: { password: fake.password } });
    await account.signIn(ctx);
    await account.setUp(ctx);
    ctx.checks.record('Delete artifact B and the group', 'PASS', Date.now());
    await account.tearDown({ ...ctx, lifecycleDone: ['Delete artifact B and the group'] });
    const status = Object.fromEntries(ctx.checks.results.map((r) => [r.name, r.status]));
    assert.equal(status[account.A.revokeKey], 'PASS');
    assert.equal(status[account.A.deleteAccount], 'PASS');
    assert.equal(fake.state.accounts.size, 0);
    assert.ok(fake.state.log.includes('POST /api/publish (key)'), 'the revoked key was tried');
  } finally {
    await fake.close();
  }
});

test('sweep: removes stale owned accounts, leaves young and foreign ones', async () => {
  const stale = 'smoke-20200101000000-aaaaaa';
  const young = `smoke-${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}-bbbbbb`;
  const foreign = 'smoke-20200101000000-cccccc';
  const fake = await startFakeDatabus({ ownedAccounts: [stale, young], foreignAccounts: [foreign] });
  try {
    const lines: string[] = [];
    const ctx = testContext(fake.url, { accountName: 'smoke-20261202000000-dddddd', config: { password: fake.password }, lines });
    await login(ctx.http, { username: USER, password: fake.password });
    await sweepStale(ctx, []);
    assert.equal(ctx.checks.results[0].status, 'PASS', lines.join('\n'));
    assert.deepEqual([...fake.state.accounts].sort(), [young]);
    assert.ok(fake.state.foreign.has(foreign));
    assert.ok(lines.some((l) => l.includes(`${foreign}> belongs to another user`)));
  } finally {
    await fake.close();
  }
});
