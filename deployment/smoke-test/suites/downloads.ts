// File URIs redirect to the download URL and the request is counted.
// Uses the file of the run's own artifact B 1.0.0, so its count starts at 0.

import { poll, expectStatus } from '../lib/databus.ts';
import { Skip } from '../lib/checks.ts';
import { C } from './lifecycle.ts';
import type { Context } from '../lib/types.ts';

const REDIRECT = 'File URI redirects (307) to the download URL';

async function run({ http, checks, plan, state, config, databus }: Context): Promise<void> {
  checks.setPhase('downloads');
  const b1 = plan.versions[2];
  const dependsOn = [C.distribution('smoke-b/1.0.0')];
  const fileOf = (): string => {
    const file = state.files.get(b1.uri);
    if (!file) throw new Error(`no file URI recorded for <${b1.uri}>`);
    return file;
  };

  let before = 0;
  await checks.run(REDIRECT, async () => {
    const file = fileOf();
    if (config.downloadCounts) before = await databus.downloadCount(file);
    const res = await http.request('GET', file);
    expectStatus(res, 307, `GET <${file}>`);
    const location = res.headers.get('location');
    if (location !== plan.downloadUrl) throw new Error(`Location is <${location}>, expected <${plan.downloadUrl}>`);
  }, { dependsOn });

  await checks.run('Download is counted', async () => {
    if (!config.downloadCounts) throw new Skip('download counting disabled (SMOKE_TEST_DOWNLOAD_COUNTS=false)');
    const file = fileOf();
    let after = before;
    try {
      await poll(async () => {
        after = await databus.downloadCount(file);
        if (!(after > before)) throw new Error('not counted yet');
      }, config.countWait * 1000, 5000);
    } catch (_) {
      throw new Error(`download was not counted within ${config.countWait}s (count still ${after})`);
    }
  }, { dependsOn: [REDIRECT] });
}

export { run, REDIRECT };
