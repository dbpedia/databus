// Builds a complete suite Context for unit tests, with quiet logs and short timeouts.

import { Checks } from '../lib/checks.ts';
import { createHttp } from '../lib/http.ts';
import { Scope } from '../lib/scope.ts';
import { createDatabus } from '../lib/databus.ts';
import { createPlan } from '../lib/resources.ts';
import { newRunState } from '../lib/types.ts';
import type { Context } from '../lib/types.ts';
import type { Config } from '../lib/config.ts';

export function testConfig(baseUrl: string, overrides: Partial<Config> = {}): Config {
  return {
    baseUrl,
    username: 'databus-smoke-test',
    password: 'correct horse',
    environment: 'test',
    timeout: 5,
    retries: 0,
    indexTimeout: 0,
    countWait: 0,
    downloadCounts: true,
    downloadUrl: 'https://f/x.ttl',
    staleMinutes: 60,
    reportDir: '',
    failAfter: '',
    warnings: [],
    ...overrides,
  };
}

export function testContext(
  baseUrl: string,
  o: { accountName?: string; config?: Partial<Config>; lines?: string[] } = {},
): Context {
  const config = testConfig(baseUrl, o.config);
  const accountName = o.accountName ?? 'smoke-20260101000000-abcdef';
  const scope = new Scope(baseUrl);
  scope.allow(accountName);
  const log = (line: string): void => { o.lines?.push(line); };
  const http = createHttp({ baseUrl, scope, secrets: [config.password], retries: 0, log });
  return {
    config,
    http,
    scope,
    log,
    checks: new Checks({ log, redact: http.redact }),
    databus: createDatabus(http),
    plan: createPlan({ baseUrl, accountName, downloadUrl: config.downloadUrl }),
    state: newRunState(),
  };
}
