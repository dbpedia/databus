// Modifications without a valid API key must be rejected and change nothing.
// All probes target the run's own test group.

import * as crypto from 'node:crypto';
import { expectStatus } from '../lib/databus.ts';
import { C } from './lifecycle.ts';
import type { Context } from '../lib/types.ts';

async function run({ http, checks, plan, databus }: Context): Promise<void> {
  checks.setPhase('auth');
  const [, a2] = plan.versions;
  // A version that is never published: a successful unauthorized publish would create it.
  const probe = { artifact: plan.artifactA, uri: `${plan.artifactA}/unauthorized`, name: 'unauthorized' };
  const publishPath = '/api/publish?fetch-file-properties=false';

  await checks.run('Publish without API key is rejected (401)', async () => {
    const res = await http.request('POST', publishPath, { auth: 'none', body: plan.publishDocument(probe) });
    expectStatus(res, 401, 'publish without x-api-key');
    await databus.expectExists(probe.uri, false);
  }, { dependsOn: [C.publishA1] });

  await checks.run('Delete without API key is rejected (401)', async () => {
    const res = await http.request('DELETE', a2.uri, { auth: 'none' });
    expectStatus(res, 401, 'delete without x-api-key');
    await databus.expectExists(a2.uri, true);
  }, { dependsOn: [C.distribution('smoke-a/2.0.0')] });

  await checks.run('Publish with an unknown API key is rejected (401/403)', async () => {
    const res = await http.request('POST', publishPath, { auth: crypto.randomUUID(), body: plan.publishDocument(probe) });
    expectStatus(res, [401, 403], 'publish with an unknown x-api-key');
    await databus.expectExists(probe.uri, false);
  }, { dependsOn: [C.publishA1] });
}

export { run };
