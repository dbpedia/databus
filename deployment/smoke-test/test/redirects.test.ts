import test from 'node:test';
import assert from 'node:assert/strict';

import * as account from '../suites/account.ts';
import * as redirects from '../suites/redirects.ts';
import { startFakeDatabus } from './fake-databus.ts';
import type { FakeOptions } from './fake-databus.ts';
import { testContext } from './helpers.ts';
import type { CheckResult } from '../lib/checks.ts';

const { R } = redirects;

async function runRedirects(o: FakeOptions, signIn = true): Promise<{ byName: Record<string, CheckResult>; urls: string[] }> {
  const fake = await startFakeDatabus(o);
  try {
    const ctx = testContext(fake.url, { config: { password: fake.password } });
    if (signIn) await account.signIn(ctx);
    await redirects.run(ctx);
    return {
      byName: Object.fromEntries(ctx.checks.results.map((r) => [r.name, r])),
      urls: fake.requests.map((r) => r.url),
    };
  } finally {
    await fake.close();
  }
}

test('redirects: a Databus that only redirects within itself passes every check', async () => {
  const { byName } = await runRedirects({});
  for (const name of Object.values(R)) {
    assert.equal(byName[name]?.status, 'PASS', `${name}: ${byName[name]?.error}`);
  }
});

test('redirects: an open redirect and the /undefined fallback fail', async () => {
  const { byName, urls } = await runRedirects({ openRedirect: true });
  assert.equal(byName[R.loginMissing].status, 'FAIL');
  assert.match(byName[R.loginMissing].error ?? '', /redirected to .*\/undefined, expected .*\/$/);
  assert.equal(byName[R.loginForeign].status, 'FAIL');
  assert.match(byName[R.loginForeign].error ?? '', /smoke-test\.invalid/);
  assert.equal(byName[R.loginProtocolRelative].status, 'FAIL');
  assert.equal(byName[R.logoutMissing].status, 'FAIL');
  assert.equal(byName[R.logoutForeign].status, 'FAIL');
  assert.equal(byName[R.loginSameOrigin].status, 'PASS');
  assert.ok(!urls.some((u) => u.includes('undefined')), 'redirects are not followed');
});

test('redirects: without a login the login checks are skipped, logout is still checked', async () => {
  const { byName } = await runRedirects({}, false);
  for (const name of [R.loginMissing, R.loginForeign, R.loginProtocolRelative, R.loginSameOrigin]) {
    assert.equal(byName[name].status, 'SKIPPED');
  }
  assert.equal(byName[R.logoutMissing].status, 'PASS');
  assert.equal(byName[R.logoutForeign].status, 'PASS');
});
