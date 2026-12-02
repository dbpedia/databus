// Settings come from SMOKE_TEST_* environment variables; a --flag of the same name
// (lower case, dashes, without the prefix) overrides them, e.g. --base-url, --count-wait.

import * as path from 'node:path';

type Kind = 'string' | 'number' | 'bool';

interface Setting {
  help: string;
  required?: boolean;
  default?: string;
  kind?: Kind;
}

const SETTINGS = {
  BASE_URL: { required: true, help: 'URL of the Databus under test' },
  USERNAME: { required: true, help: 'username of the Keycloak test user' },
  PASSWORD: { required: true, help: 'password of the Keycloak test user' },
  ENVIRONMENT: { default: 'custom', help: 'label for the report, e.g. staging or production' },
  TIMEOUT: { default: '20', kind: 'number', help: 'seconds per HTTP request' },
  RETRIES: { default: '2', kind: 'number', help: 'extra attempts on network errors and 5xx' },
  INDEX_TIMEOUT: { default: '30', kind: 'number', help: 'seconds to wait for a change to show up in queries' },
  COUNT_WAIT: { default: '90', kind: 'number', help: 'seconds to wait for a download to be counted' },
  DOWNLOAD_COUNTS: { default: 'true', kind: 'bool', help: 'false skips the download-counting check' },
  DOWNLOAD_URL: { default: 'https://raw.githubusercontent.com/dbpedia/databus/main/deployment/smoke-test/fixtures/smoke-file.ttl', help: 'download URL of the test distribution' },
  STALE_MINUTES: { default: '60', kind: 'number', help: 'leftover smoke-test accounts older than this are removed' },
  REPORT_DIR: { default: '', help: 'report directory (default ./smoke-report/<environment>-<timestamp>)' },
  FAIL_AFTER: { default: '', help: 'test hook: fail on purpose after the named step (publish)' },
} satisfies Record<string, Setting>;

type Key = keyof typeof SETTINGS;

export interface Config {
  baseUrl: string;
  username: string;
  password: string;
  environment: string;
  /** seconds */
  timeout: number;
  retries: number;
  /** seconds */
  indexTimeout: number;
  /** seconds */
  countWait: number;
  downloadCounts: boolean;
  downloadUrl: string;
  staleMinutes: number;
  reportDir: string;
  failAfter: string;
  warnings: string[];
}

class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

// Settings of the first version, when the runner used a hand-made account and API key.
const REMOVED = ['SMOKE_TEST_ACCOUNT', 'SMOKE_TEST_API_KEY'];

const envName = (key: string): string => `SMOKE_TEST_${key}`;
const flagName = (key: string): string => `--${key.toLowerCase().replace(/_/g, '-')}`;

function parseFlags(argv: string[]): Record<string, string> {
  const flags: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) throw new ConfigError(`Unexpected argument: ${arg}`);
    const eq = arg.indexOf('=');
    if (eq > 0) {
      flags[arg.slice(0, eq)] = arg.slice(eq + 1);
    } else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
      flags[arg] = argv[++i];
    } else {
      flags[arg] = 'true';
    }
  }
  return flags;
}

function usage(): string {
  const lines = ['Usage: node deployment/smoke-test/run.ts [--flag value ...]', '', 'Settings (environment variable / flag):'];
  for (const [key, s] of Object.entries(SETTINGS) as [Key, Setting][]) {
    const def = s.required ? 'required' : `default: ${s.default === '' ? '(none)' : s.default}`;
    lines.push(`  ${envName(key).padEnd(30)} ${flagName(key).padEnd(18)} ${s.help} (${def})`);
  }
  return lines.join('\n');
}

function loadConfig(env: Record<string, string | undefined>, argv: string[], now: Date = new Date()): Config {
  const flags = parseFlags(argv);
  const known = new Set([...Object.keys(SETTINGS).map(flagName), '--help']);
  for (const flag of Object.keys(flags)) {
    if (!known.has(flag)) throw new ConfigError(`Unknown flag: ${flag}`);
  }

  const raw = {} as Record<Key, string>;
  const missing: string[] = [];
  for (const [key, s] of Object.entries(SETTINGS) as [Key, Setting][]) {
    const value = flags[flagName(key)] ?? env[envName(key)] ?? s.default ?? '';
    if (s.required && !value) missing.push(envName(key));
    raw[key] = value;
  }
  if (missing.length > 0) {
    throw new ConfigError(`Missing required setting: ${missing.join(', ')}`);
  }

  const number = (key: Key): number => {
    const value = Number(raw[key]);
    if (!Number.isFinite(value) || value < 0) throw new ConfigError(`${envName(key)} must be a non-negative number`);
    return value;
  };
  const bool = (key: Key): boolean => {
    const value = raw[key].toLowerCase();
    if (value !== 'true' && value !== 'false') throw new ConfigError(`${envName(key)} must be true or false`);
    return value === 'true';
  };

  const baseUrl = raw.BASE_URL.replace(/\/+$/, '');
  if (!/^https?:\/\//.test(baseUrl)) throw new ConfigError('SMOKE_TEST_BASE_URL must start with http:// or https://');

  return {
    baseUrl,
    username: raw.USERNAME,
    password: raw.PASSWORD,
    environment: raw.ENVIRONMENT,
    timeout: number('TIMEOUT'),
    retries: number('RETRIES'),
    indexTimeout: number('INDEX_TIMEOUT'),
    countWait: number('COUNT_WAIT'),
    downloadCounts: bool('DOWNLOAD_COUNTS'),
    downloadUrl: raw.DOWNLOAD_URL,
    staleMinutes: number('STALE_MINUTES'),
    reportDir: raw.REPORT_DIR || path.join('smoke-report', `${raw.ENVIRONMENT}-${stamp(now)}`),
    failAfter: raw.FAIL_AFTER,
    warnings: REMOVED.filter((name) => env[name] !== undefined)
      .map((name) => `${name} is no longer used: the runner logs in as the test user and creates its own account and API key.`),
  };
}

/** yyyymmddHHMMss in UTC */
function stamp(date: Date): string {
  return date.toISOString().replace(/[-:T]/g, '').slice(0, 14);
}

export { loadConfig, ConfigError, usage, stamp, SETTINGS };
