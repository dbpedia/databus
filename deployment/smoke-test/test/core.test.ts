import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { loadConfig, ConfigError } from '../lib/config.ts';
import { createHttp } from '../lib/http.ts';
import { Checks, Skip } from '../lib/checks.ts';
import { Scope, ScopeError } from '../lib/scope.ts';
import { buildReport, writeReport } from '../lib/report.ts';
import { accountName, accountCreatedAt, createPlan } from '../lib/resources.ts';
import { startStub } from './stub-server.ts';

const KEY = 'secret-key-0123456789';
const quiet = () => {};

test('config: required settings and defaults', () => {
  const env = { SMOKE_TEST_BASE_URL: 'https://x.org/', SMOKE_TEST_USERNAME: 'u', SMOKE_TEST_PASSWORD: KEY };
  const c = loadConfig(env, []);
  assert.equal(c.baseUrl, 'https://x.org');
  assert.equal(c.indexTimeout, 30);
  assert.equal(c.downloadCounts, true);
  assert.match(c.reportDir, /smoke-report[\\/]custom-\d{14}$/);

  const flags = loadConfig(env, ['--count-wait', '5', '--download-counts=false', '--environment', 'staging']);
  assert.equal(flags.countWait, 5);
  assert.equal(flags.downloadCounts, false);
  assert.equal(flags.environment, 'staging');

  assert.equal(c.password, KEY);
  assert.deepEqual(c.warnings, []);
  assert.match(loadConfig({ ...env, SMOKE_TEST_ACCOUNT: 'smoke' }, []).warnings[0], /SMOKE_TEST_ACCOUNT is no longer used/);

  assert.throws(() => loadConfig({}, []), (e) => e instanceof ConfigError
    && /SMOKE_TEST_BASE_URL, SMOKE_TEST_USERNAME, SMOKE_TEST_PASSWORD/.test(e.message));
  assert.throws(() => loadConfig(env, ['--bogus', '1']), /Unknown flag/);
});

test('http: timeout, retry on 5xx and give-up', async () => {
  let calls = 0;
  const stub = await startStub({
    'GET /slow': () => ({ delayMs: 500, body: 'late' }),
    'GET /flaky': () => (++calls < 3 ? { status: 503 } : { body: 'ok' }),
    'GET /down': () => ({ status: 502 }),
  });
  try {
    const http = createHttp({ baseUrl: stub.url, scope: new Scope(stub.url), timeoutMs: 100, retries: 2, retryDelayMs: 1 });
    await assert.rejects(http.request('GET', '/slow'), /timed out after 100ms/);
    const flaky = await http.request('GET', '/flaky');
    assert.equal(flaky.status, 200);
    assert.equal(calls, 3);
    const down = await http.request('GET', '/down');
    assert.equal(down.status, 502, 'last 5xx is returned after the retries');
    assert.equal(stub.requests.filter((r) => r.url === '/down').length, 3);
  } finally {
    await stub.close();
  }
});

test('http: API key is sent only when asked and never shows up in output', async () => {
  const stub = await startStub({ 'GET /echo': (req) => ({ body: `you sent ${req.headers['x-api-key']}` }) });
  const logged: string[] = [];
  try {
    const http = createHttp({ baseUrl: stub.url, scope: new Scope(stub.url), timeoutMs: 1000, retries: 1, retryDelayMs: 1, log: (l) => logged.push(l) });
    await assert.rejects(http.request('GET', '/echo', { auth: 'key' }), /no API key available yet/);
    http.setApiKey(KEY);
    const res = await http.request('GET', '/echo', { auth: 'key' });
    assert.equal(stub.requests[0].headers['x-api-key'], KEY);
    assert.ok(!res.text.includes(KEY));
    await http.request('GET', '/echo');
    assert.equal(stub.requests[1].headers['x-api-key'], undefined);
    assert.equal(stub.requests[1].headers.cookie, undefined, 'no cookies without session: true');
    await assert.rejects(http.request('GET', `http://127.0.0.1:1/${KEY}`), (e) => !(e as Error).message.includes(KEY));
    assert.ok(logged.every((l) => !l.includes(KEY)));
  } finally {
    await stub.close();
  }
});

test('scope: writes outside the allowed smoke-test accounts send no request', async () => {
  const stub = await startStub({ 'DELETE *': () => ({ status: 204 }), 'POST *': () => ({ status: 200 }) });
  const run = 'smoke-20261202101112-abcdef';
  const other = 'smoke-20261202101112-999999';
  try {
    const scope = new Scope(stub.url);
    assert.throws(() => scope.allow('dbpedia'), ScopeError, 'only smoke-test names can be allowed');
    scope.allow(run);
    const http = createHttp({ baseUrl: stub.url, scope, retries: 0 });
    http.setApiKey(KEY);
    const reject = (method: string, url: string, body?: unknown) => assert.rejects(http.request(method, url, { auth: 'key', body }), ScopeError);
    await reject('DELETE', `${stub.url}/dbpedia/mappings`);
    await reject('DELETE', `${stub.url}/${other}/smoke-group`);
    await reject('DELETE', `${stub.url}/${run}`);
    await reject('POST', '/api/publish', { '@graph': [{ '@id': `${stub.url}/${run}/g` }, { '@id': `${stub.url}/dbpedia/g/a/v` }] });
    await reject('POST', '/api/account/delete', { accountName: 'dbpedia' });
    await reject('POST', '/api/account/delete', { accountName: other });
    await reject('POST', '/api/account/create', { name: other });
    await reject('POST', '/api/account/api-key/delete', { accountName: 'dbpedia', keyname: 'k' });
    await reject('POST', '/api/account/webid/add', { accountName: run });
    assert.equal(stub.requests.length, 0);

    await http.request('DELETE', `${stub.url}/${run}/smoke-group/smoke-a/1.0.0`, { auth: 'key' });
    await http.request('POST', '/api/publish?fetch-file-properties=false', { auth: 'key', body: { '@graph': [{ '@id': `${stub.url}/${run}/smoke-group/smoke-a/1.0.0`, publisher: `${stub.url}/${run}#this` }] } });
    await http.request('POST', '/api/account/create', { session: true, body: { name: run } });
    await http.request('POST', '/api/account/api-key/delete', { session: true, body: { accountName: run, keyname: 'smoke-test' } });
    assert.equal(stub.requests.length, 4);

    const checks = new Checks({ log: quiet });
    await checks.run('out of scope', () => http.request('DELETE', `${stub.url}/dbpedia/x`));
    assert.equal(checks.results[0].status, 'FAIL');
    assert.equal(stub.requests.length, 4);
  } finally {
    await stub.close();
  }
});

test('checks: dependencies skip, exit code, interrupt', async () => {
  const lines: string[] = [];
  const checks = new Checks({ log: (l) => lines.push(l) });
  await checks.run('a', async () => 'value');
  await checks.run('b', async () => { throw new Error('boom'); });
  await checks.run('c', async () => {}, { dependsOn: ['a', 'b'] });
  await checks.run('d', async () => { throw new Skip('not supported'); });
  assert.deepEqual(checks.results.map((r) => r.status), ['PASS', 'FAIL', 'SKIPPED', 'SKIPPED']);
  assert.equal(checks.results[2].error, 'depends on: b');
  assert.equal(checks.exitCode, 1);
  assert.match(lines[1], /^\[FAIL\] b \(boom\)/);

  const ok = new Checks({ log: quiet });
  await ok.run('a', async () => {});
  await ok.run('s', async () => { throw new Skip('x'); });
  assert.equal(ok.exitCode, 0);
  assert.equal(ok.status, 'PASS');

  ok.interrupted = 'SIGINT';
  let ran = false;
  await ok.run('later', async () => { ran = true; });
  await ok.run('cleanup', async () => { ran = true; }, { always: true });
  assert.equal(ok.byName.get('later')?.status, 'SKIPPED');
  assert.equal(ok.byName.get('cleanup')?.status, 'PASS');
  assert.ok(ran);
});

test('report: mixed run writes JSON and Markdown with errors and without the key', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-report-'));
  const summary = path.join(dir, 'summary.md');
  const checks = new Checks({ log: quiet });
  checks.setPhase('p');
  checks.record('passes', 'PASS', Date.now());
  checks.record('fails', 'FAIL', Date.now(), `bad | thing with ${KEY}`);
  checks.record('skips', 'SKIPPED', Date.now(), 'depends on: fails');
  const report = buildReport({
    target: 'https://x.org', environment: 'staging', databusVersion: '2.2.0',
    startedAt: new Date('2026-01-01T00:00:00Z'), finishedAt: new Date('2026-01-01T00:01:00Z'),
    checks, leftovers: ['https://x.org/smoke/smoke-1'],
  });
  const redact = (t: string) => t.split(KEY).join('***');
  const files = writeReport(report, path.join(dir, 'out'), redact, { GITHUB_STEP_SUMMARY: summary });

  const json = JSON.parse(fs.readFileSync(files.json, 'utf8'));
  assert.equal(json.status, 'FAIL');
  assert.equal(json.environment, 'staging');
  assert.equal(json.databusVersion, '2.2.0');
  assert.equal(json.checks.find((c: { name: string }) => c.name === 'fails').error, 'bad | thing with ***');
  assert.deepEqual(json.leftovers, ['https://x.org/smoke/smoke-1']);

  const md = fs.readFileSync(files.markdown, 'utf8');
  assert.match(md, /❌ FAIL/);
  assert.match(md, /\| p \| fails \| FAIL \| .* \| bad \\\| thing with \*\*\* \|/);
  assert.match(md, /Leftover resources/);
  assert.equal(fs.readFileSync(summary, 'utf8'), md);
  for (const f of [files.json, files.markdown, summary]) assert.ok(!fs.readFileSync(f, 'utf8').includes(KEY));
});

test('resources: unique, in-scope, dated account names', () => {
  const now = new Date('2026-12-02T10:11:12Z');
  const a = accountName(now);
  const b = accountName(now);
  assert.notEqual(a, b);
  assert.match(a, /^smoke-20261202101112-[0-9a-f]{6}$/);
  assert.equal(accountCreatedAt(a)?.toISOString(), '2026-12-02T10:11:12.000Z');
  assert.equal(accountCreatedAt('smoke-manual'), null);

  for (const name of [a, b]) {
    const scope = new Scope('https://x.org');
    scope.allow(name);
    const plan = createPlan({ baseUrl: 'https://x.org', accountName: name, downloadUrl: 'https://f/x.ttl' });
    assert.doesNotThrow(() => scope.assertPublishable(plan.publishDocument(plan.versions[0], { withGroup: true })));
    for (const v of plan.versions) scope.assertWritable(v.uri);
    // The server's SHACL shapes require path segments of at least 3 characters.
    for (const v of plan.versions) assert.ok(v.uri.split('/').slice(4).every((s) => s.length >= 3), v.uri);
  }
});
