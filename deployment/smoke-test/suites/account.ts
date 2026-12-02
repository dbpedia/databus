// Login as the Keycloak test user, then the run's own account and API key:
// created before the lifecycle, revoked and deleted after it.

import { login } from '../lib/login.ts';
import { poll, expectStatus } from '../lib/databus.ts';
import type { Context } from '../lib/types.ts';

const A = {
  login: 'Log in as the test user through the identity provider',
  createWithoutLogin: 'Account creation without login is rejected (401)',
  createAccount: 'Create the test account',
  createKey: 'Create an API key for the test account',
  revokeKey: 'Revoke the API key (it then gets 401)',
  deleteAccount: 'Delete the test account',
};

async function signIn({ http, checks, config }: Pick<Context, 'http' | 'checks' | 'config'>): Promise<void> {
  checks.setPhase('login');
  await checks.run(A.login, () => login(http, { username: config.username, password: config.password }));
}

async function setUp({ http, checks, plan, state, config, databus }: Context): Promise<void> {
  checks.setPhase('account');
  const timeout = config.indexTimeout * 1000;

  await checks.run(A.createWithoutLogin, async () => {
    const res = await http.request('POST', '/api/account/create', {
      body: { name: plan.accountName, label: 'Databus smoke test' },
      accept: 'application/json',
    });
    expectStatus(res, 401, 'account creation without session or API key');
    await databus.expectExists(plan.account, false);
  });

  await checks.run(A.createAccount, async () => {
    state.accountAttempted = true;
    const res = await databus.createAccount(plan.accountName);
    expectStatus(res, 200, `create account ${plan.accountName}`);
    await poll(() => databus.expectExists(plan.account, true), timeout);
  }, { dependsOn: [A.login] });

  await checks.run(A.createKey, async () => {
    const res = await databus.createApiKey(plan.accountName, plan.keyName);
    expectStatus(res, 200, `create API key for ${plan.accountName}`);
    let apikey: unknown;
    try {
      apikey = res.json().apikey;
    } catch (_) {
      // reported below
    }
    if (typeof apikey !== 'string' || apikey.length === 0) throw new Error('the answer holds no API key');
    http.setApiKey(apikey);
    state.keyCreated = true;
  }, { dependsOn: [A.createAccount] });
}

async function tearDown({ http, checks, plan, state, config, databus, lifecycleDone }: Context & { lifecycleDone: string[] }): Promise<void> {
  checks.setPhase('account');
  const timeout = config.indexTimeout * 1000;

  await checks.run(A.revokeKey, async () => {
    const revoked = http.apiKey;
    const res = await databus.deleteApiKey(plan.accountName, plan.keyName);
    expectStatus(res, 200, `delete API key of ${plan.accountName}`);
    state.keyRevoked = true;
    // A probe that the revoked key must not be able to publish.
    const probe = { artifact: plan.artifactA, uri: `${plan.artifactA}/revoked`, name: 'revoked' };
    const publish = await http.request('POST', '/api/publish?fetch-file-properties=false', {
      auth: revoked ?? 'none',
      body: plan.publishDocument(probe, { withGroup: true }),
    });
    expectStatus(publish, 401, 'publish with the revoked API key');
  }, { dependsOn: [A.createKey] });

  await checks.run(A.deleteAccount, async () => {
    const res = await databus.deleteAccount(plan.accountName);
    expectStatus(res, 200, `delete account ${plan.accountName}`);
    state.accountDeleted = true;
    await poll(() => databus.expectExists(plan.account, false), timeout);
    // Only after the revoke check passed: a revoked key that still worked may have re-created resources,
    // and deleting the account then would orphan them. Cleanup takes over in that case.
  }, { dependsOn: [A.createAccount, A.revokeKey, ...lifecycleDone] });
}

export { signIn, setUp, tearDown, A };
