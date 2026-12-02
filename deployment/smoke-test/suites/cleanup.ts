// Removes what the run created (always, also after failures) and stale smoke-test accounts of earlier runs.
// Everything here uses the login session, which owns the accounts, so it also works after the API key is gone.

import { accountCreatedAt } from '../lib/resources.ts';
import { poll } from '../lib/databus.ts';
import type { Resource } from '../lib/databus.ts';
import type { Plan } from '../lib/resources.ts';
import type { Context } from '../lib/types.ts';

const SESSION = { session: true };

function knownResources(plan: Plan): Resource[] {
  return [
    ...plan.versions.map((v) => ({ uri: v.uri, type: 'Version' as const })),
    { uri: `${plan.artifactA}/unauthorized`, type: 'Version' as const },
    { uri: `${plan.artifactA}/revoked`, type: 'Version' as const },
    { uri: plan.artifactA, type: 'Artifact' as const },
    { uri: plan.artifactB, type: 'Artifact' as const },
    { uri: plan.group, type: 'Group' as const },
  ];
}

/**
 * Deletes an account's groups bottom-up, then the account. Returns the URIs that are still there.
 * An account is only deleted once nothing is left under it, so no group is ever orphaned.
 */
async function removeAccount(
  { databus, config }: Pick<Context, 'databus' | 'config'>,
  accountName: string,
  account: string,
  knownGroups: { group: string; known: Resource[] }[],
): Promise<string[] | { notOwned: true }> {
  const timeout = config.indexTimeout * 1000;
  const groups = new Map(knownGroups.map((g) => [g.group, g.known]));
  try {
    for (const group of await databus.groupsWithPrefix(`${account}/`)) {
      if (!groups.has(group)) groups.set(group, [{ uri: group, type: 'Group' as const }]);
    }
  } catch (_) {
    // SPARQL unavailable: the known groups are still tried.
  }
  const remaining: string[] = [];
  for (const [group, known] of groups) {
    remaining.push(...await databus.deleteGroupTree(group, known, timeout, SESSION));
  }
  if (remaining.length > 0) return [...remaining, account];

  if (!(await databus.exists(account))) return [];
  const res = await databus.deleteAccount(accountName);
  if (res.status === 401 || res.status === 403) {
    return { notOwned: true };
  }
  try {
    await poll(() => databus.expectExists(account, false), timeout);
    return [];
  } catch (_) {
    return [account];
  }
}

async function cleanupRun(ctx: Context): Promise<void> {
  const { checks, plan, state, databus } = ctx;
  checks.setPhase('cleanup');
  await checks.run('Cleanup removed all test resources', async () => {
    if (state.keyCreated && !state.keyRevoked) {
      try { await databus.deleteApiKey(plan.accountName, plan.keyName); } catch (_) { /* the account delete removes it too */ }
    }
    if (state.accountDeleted) {
      await databus.expectExists(plan.account, false);
      return;
    }
    const result = await removeAccount(ctx, plan.accountName, plan.account, [{ group: plan.group, known: knownResources(plan) }]);
    if (!Array.isArray(result)) throw new Error(`the test user does not own <${plan.account}>`);
    state.leftovers.push(...result);
    if (result.length > 0) throw new Error(`could not remove: ${result.join(', ')}`);
  }, { always: true });
}

async function sweepStale(ctx: Context, dependsOn: string[]): Promise<void> {
  const { checks, plan, state, config, databus, log, scope } = ctx;
  checks.setPhase('sweep');
  await checks.run(`Remove smoke-test accounts older than ${config.staleMinutes} min`, async () => {
    const cutoff = Date.now() - config.staleMinutes * 60 * 1000;
    const names = await databus.ownedSmokeAccounts();
    const failed: string[] = [];
    for (const name of names) {
      const created = accountCreatedAt(name);
      if (name === plan.accountName || !created || created.getTime() > cutoff) continue;
      scope.allow(name);
      const account = `${plan.account.slice(0, plan.account.lastIndexOf('/'))}/${name}`;
      log(`       removing stale account <${account}> (created ${created.toISOString()})`);
      const result = await removeAccount(ctx, name, account, []);
      if (!Array.isArray(result)) {
        log(`       <${account}> belongs to another user, left alone`);
        continue;
      }
      failed.push(...result);
    }
    state.leftovers.push(...failed);
    if (failed.length > 0) throw new Error(`could not remove: ${failed.join(', ')}`);
  }, { dependsOn });
}

export { cleanupRun, sweepStale, knownResources, removeAccount };
