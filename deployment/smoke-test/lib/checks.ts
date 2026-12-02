// Records check results. A check whose dependency did not pass is SKIPPED instead of run,
// so one early failure does not cascade into a wall of FAILs.

import type { Log } from './types.ts';

const PASS = 'PASS';
const FAIL = 'FAIL';
const SKIPPED = 'SKIPPED';

export type CheckStatus = typeof PASS | typeof FAIL | typeof SKIPPED;

export interface CheckResult {
  name: string;
  phase: string | null;
  status: CheckStatus;
  durationMs: number;
  error?: string;
}

export interface RunOptions {
  /** checks that must have passed; otherwise this one is SKIPPED */
  dependsOn?: string[];
  /** run even after an interrupt (cleanup) */
  always?: boolean;
}

class Skip extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'Skip';
  }
}

class Checks {
  log: Log;
  redact: (text: string) => string;
  results: CheckResult[] = [];
  byName = new Map<string, CheckResult>();
  phase: string | null = null;
  /** the signal that interrupted the run, or false */
  interrupted: string | false = false;

  constructor(o: { log?: Log; redact?: (text: string) => string } = {}) {
    this.log = o.log || ((line) => console.log(line));
    this.redact = o.redact || ((text) => text);
  }

  setPhase(phase: string): void {
    this.phase = phase;
  }

  passed(name: string): boolean {
    return this.byName.get(name)?.status === PASS;
  }

  /**
   * Runs one check. Returns the value of fn when it passes, undefined otherwise.
   * fn may throw `new Skip(reason)` to report SKIPPED.
   */
  async run<T>(name: string, fn: () => Promise<T>, o: RunOptions = {}): Promise<T | undefined> {
    const started = Date.now();
    if (this.interrupted && !o.always) {
      return this.record(name, SKIPPED, started, 'run interrupted');
    }
    const missing = (o.dependsOn || []).filter((dep) => !this.passed(dep));
    if (missing.length > 0) {
      return this.record(name, SKIPPED, started, `depends on: ${missing.join(', ')}`);
    }
    try {
      const value = await fn();
      this.record(name, PASS, started);
      return value;
    } catch (err) {
      if (err instanceof Skip) return this.record(name, SKIPPED, started, err.message);
      return this.record(name, FAIL, started, err instanceof Error ? err.message : String(err));
    }
  }

  record(name: string, status: CheckStatus, started: number, error?: string): undefined {
    const result: CheckResult = {
      name,
      phase: this.phase,
      status,
      durationMs: Date.now() - started,
    };
    if (error) result.error = this.redact(error);
    this.results.push(result);
    this.byName.set(name, result);
    const label = status === PASS ? '[PASS]' : status === FAIL ? '[FAIL]' : '[SKIP]';
    const detail = error ? ` (${result.error})` : '';
    this.log(`${label.padEnd(7)}${name}${detail}`);
    return undefined;
  }

  get failed(): CheckResult[] {
    return this.results.filter((r) => r.status === FAIL);
  }

  get status(): typeof PASS | typeof FAIL {
    return this.failed.length === 0 ? PASS : FAIL;
  }

  get exitCode(): 0 | 1 {
    return this.failed.length === 0 ? 0 : 1;
  }
}

export { Checks, Skip, PASS, FAIL, SKIPPED };
