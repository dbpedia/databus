#!/usr/bin/env node
// Post-deployment smoke test for a live Databus. See README.md next to this file.
// Exit codes: 0 all checks passed, 1 at least one check failed, 2 invalid configuration.

import * as path from 'node:path';
import { loadConfig, ConfigError, usage } from './lib/config.ts';
import { createHttp } from './lib/http.ts';
import { Checks } from './lib/checks.ts';
import { Scope } from './lib/scope.ts';
import { createDatabus, expectStatus } from './lib/databus.ts';
import { accountName, createPlan } from './lib/resources.ts';
import { buildReport, writeReport } from './lib/report.ts';
import * as ui from './suites/ui.ts';
import * as account from './suites/account.ts';
import * as lifecycle from './suites/lifecycle.ts';
import * as auth from './suites/auth.ts';
import * as downloads from './suites/downloads.ts';
import * as redirects from './suites/redirects.ts';
import { cleanupRun, sweepStale } from './suites/cleanup.ts';
import { newRunState } from './lib/types.ts';
import type { Context, Log } from './lib/types.ts';
import type { Config } from './lib/config.ts';

/** Runs the suite and returns the exit code. `signals: false` leaves SIGINT/SIGTERM alone (tests). */
async function main(
  env: Record<string, string | undefined>,
  argv: string[],
  o: { log?: Log; signals?: boolean } = {},
): Promise<number> {
  const log: Log = o.log || ((line) => console.log(line));

  if (argv.includes('--help')) {
    log(usage());
    return 0;
  }

  let config: Config;
  try {
    config = loadConfig(env, argv);
  } catch (err) {
    if (!(err instanceof ConfigError)) throw err;
    log(`Configuration error: ${err.message}\n\n${usage()}`);
    return 2;
  }

  for (const warning of config.warnings) log(`Warning: ${warning}`);

  const startedAt = new Date();
  const scope = new Scope(config.baseUrl);
  const http = createHttp({
    baseUrl: config.baseUrl,
    secrets: [config.password],
    scope,
    timeoutMs: config.timeout * 1000,
    retries: config.retries,
    log,
  });
  const checks = new Checks({ log, redact: http.redact });
  const databus = createDatabus(http);
  const plan = createPlan({
    baseUrl: config.baseUrl,
    accountName: accountName(startedAt),
    downloadUrl: config.downloadUrl,
  });
  scope.allow(plan.accountName);
  const state = newRunState();
  const ctx: Context = { config, http, checks, databus, plan, state, log, scope };

  const onSignal = (signal: string): void => {
    if (checks.interrupted) process.exit(130);
    checks.interrupted = signal;
    log(`\n${signal} received: skipping remaining checks and cleaning up (press again to exit at once)`);
  };
  if (o.signals !== false) {
    process.on('SIGINT', onSignal);
    process.on('SIGTERM', onSignal);
  }

  log(`Databus smoke test against ${config.baseUrl} (${config.environment})`);
  log(`Test account: <${plan.account}>\n`);

  let databusVersion = 'unknown';
  try {
    checks.setPhase('preflight');
    const reachable = await checks.run('Databus is reachable', async () => {
      const res = await http.request('GET', '/res/context.jsonld', { accept: 'application/ld+json' });
      expectStatus(res, 200, 'GET /res/context.jsonld');
      return true;
    });
    if (reachable) {
      databusVersion = await ui.databusVersion(http);
      log(`       Databus version: ${databusVersion}`);
      await ui.run(ctx);
      await account.signIn(ctx);
      await redirects.run(ctx);
      await sweepStale(ctx, [account.A.login]);
      await account.setUp(ctx);
      const continueRun = await lifecycle.publish({ ...ctx, prerequisites: [account.A.createKey] });
      if (continueRun) {
        await lifecycle.read(ctx);
        await auth.run(ctx);
        await downloads.run(ctx);
        await lifecycle.remove(ctx);
        await account.tearDown({ ...ctx, lifecycleDone: [lifecycle.C.deleteGroup] });
      }
    }
  } catch (err) {
    await checks.run('Runner finished without internal error', async () => { throw err; }, { always: true });
  } finally {
    if (state.accountAttempted) await cleanupRun(ctx);
    if (checks.interrupted) {
      checks.setPhase('cleanup');
      await checks.run(`Run completed without interruption`, async () => {
        throw new Error(`interrupted by ${checks.interrupted}`);
      }, { always: true });
    }
    if (o.signals !== false) {
      process.off('SIGINT', onSignal);
      process.off('SIGTERM', onSignal);
    }
  }

  const report = buildReport({
    target: config.baseUrl,
    environment: config.environment,
    databusVersion,
    startedAt,
    finishedAt: new Date(),
    checks,
    leftovers: state.leftovers,
  });
  const files = writeReport(report, config.reportDir, http.redact, env);

  log('');
  if (checks.status === 'PASS') {
    log(`Overall: PASS (${checks.results.length} checks)`);
  } else {
    log(`Overall: FAIL (${checks.failed.length} failed: ${checks.failed.map((r) => r.name).join('; ')})`);
  }
  log(`Report: ${files.markdown}`);
  return checks.exitCode;
}

export { main };

// Run only when started as a script, not when imported by the tests.
if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  main(process.env, process.argv.slice(2)).then(
    (code) => { process.exitCode = code; },
    (err) => { console.error(err); process.exitCode = 1; },
  );
}
