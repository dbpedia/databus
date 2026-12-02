import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { main } from '../run.ts';
import * as lifecycle from '../suites/lifecycle.ts';
import { startStub, emptySparql } from './stub-server.ts';
import { startFakeDatabus } from './fake-databus.ts';
import type { FakeDatabus } from './fake-databus.ts';
import type { Report } from '../lib/report.ts';
import { testContext } from './helpers.ts';

function envFor(fake: FakeDatabus, extra: Record<string, string> = {}): Record<string, string> {
  return {
    SMOKE_TEST_BASE_URL: fake.url,
    SMOKE_TEST_USERNAME: 'databus-smoke-test',
    SMOKE_TEST_PASSWORD: fake.password,
    SMOKE_TEST_REPORT_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-run-')),
    SMOKE_TEST_INDEX_TIMEOUT: '0',
    SMOKE_TEST_RETRIES: '0',
    ...extra,
  };
}

const readReport = (env: Record<string, string>): Report => JSON.parse(fs.readFileSync(path.join(env.SMOKE_TEST_REPORT_DIR, 'report.json'), 'utf8'));

test('missing required setting exits with 2, names it and sends no request', async () => {
  const stub = await startStub({});
  const lines: string[] = [];
  try {
    const code = await main({ SMOKE_TEST_BASE_URL: stub.url, SMOKE_TEST_USERNAME: 'u' }, [], { log: (l) => lines.push(l), signals: false });
    assert.equal(code, 2);
    assert.match(lines.join('\n'), /Missing required setting: SMOKE_TEST_PASSWORD/);
    assert.equal(stub.requests.length, 0);
  } finally {
    await stub.close();
  }
});

test('old settings get a "no longer used" warning', async () => {
  const fake = await startFakeDatabus();
  const lines: string[] = [];
  try {
    await main(envFor(fake, { SMOKE_TEST_API_KEY: 'old-key-value', SMOKE_TEST_FAIL_AFTER: 'publish' }), [], { log: (l) => lines.push(l), signals: false });
    assert.match(lines[0], /Warning: SMOKE_TEST_API_KEY is no longer used/);
  } finally {
    await fake.close();
  }
});

test('rejected publish fails with status and body, dependents are skipped, cleanup still runs', async () => {
  const fake = await startFakeDatabus({ publishStatus: 400 });
  const env = envFor(fake);
  try {
    const code = await main(env, [], { log: () => {}, signals: false });
    assert.equal(code, 1);
    const byName = Object.fromEntries(readReport(env).checks.map((c) => [c.name, c]));
    const publish = byName[lifecycle.C.publishA1];
    assert.equal(publish.status, 'FAIL');
    assert.match(publish.error ?? '', /expected 200, got 400: .*SHACL validation error/);
    for (const name of [lifecycle.C.groupLists, lifecycle.C.sparqlAll, lifecycle.C.deleteV1, 'Download is counted']) {
      assert.equal(byName[name].status, 'SKIPPED', name);
    }
    assert.equal(byName['Cleanup removed all test resources'].status, 'PASS');
    assert.equal(fake.state.accounts.size, 0);
  } finally {
    await fake.close();
  }
});

test('SPARQL checks fail after the deadline when published resources never show up', async () => {
  const stub = await startStub({ 'POST /sparql': () => emptySparql(), 'GET *': () => ({ status: 404 }) });
  try {
    const ctx = testContext(stub.url, { config: { indexTimeout: 0.5 } });
    for (const name of [lifecycle.C.publishA1, lifecycle.C.publishA2, lifecycle.C.publishB1]) ctx.checks.record(name, 'PASS', Date.now());
    const started = Date.now();
    await lifecycle.read(ctx);
    assert.equal(ctx.checks.byName.get(lifecycle.C.sparqlVersions)?.status, 'FAIL');
    assert.match(ctx.checks.byName.get(lifecycle.C.sparqlVersions)?.error ?? '', /found \[\], expected/);
    assert.equal(ctx.checks.byName.get(lifecycle.C.sparqlAll)?.status, 'FAIL');
    assert.ok(Date.now() - started < 10000);
  } finally {
    await stub.close();
  }
});

test('interrupt skips the remaining checks, still cleans up and fails the run', async () => {
  const fake = await startFakeDatabus({ publishDelayMs: 300 });
  const env = envFor(fake);
  try {
    const running = main(env, [], { log: () => {} });
    // Interrupt while the first publish is in flight.
    await new Promise<void>((resolve) => {
      const wait = setInterval(() => {
        if (fake.requests.some((r) => r.url.startsWith('/api/publish'))) { clearInterval(wait); resolve(); }
      }, 10);
    });
    process.emit('SIGINT', 'SIGINT');
    const code = await running;
    assert.equal(code, 1);
    const byName = Object.fromEntries(readReport(env).checks.map((c) => [c.name, c]));
    assert.equal(byName[lifecycle.C.publishA2].status, 'SKIPPED');
    assert.equal(byName[lifecycle.C.publishA2].error, 'run interrupted');
    assert.equal(byName['Cleanup removed all test resources'].status, 'PASS');
    assert.equal(byName['Run completed without interruption'].status, 'FAIL');
    assert.equal(fake.state.accounts.size, 0);
    assert.equal(process.listenerCount('SIGINT'), 0, 'signal handlers are removed');
  } finally {
    await fake.close();
  }
});
