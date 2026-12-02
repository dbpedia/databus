// Types shared by the runner and its suites.

import type { Config } from './config.ts';
import type { Http } from './http.ts';
import type { Checks } from './checks.ts';
import type { Databus } from './databus.ts';
import type { Plan } from './resources.ts';
import type { Scope } from './scope.ts';

export type Log = (line: string) => void;

export interface RunState {
  accountAttempted: boolean;
  keyCreated: boolean;
  keyRevoked: boolean;
  accountDeleted: boolean;
  publishAttempted: boolean;
  /** version URI -> Databus file URI of its distribution */
  files: Map<string, string>;
  /** URIs a cleanup or sweep could not remove */
  leftovers: string[];
}

/** Everything a suite needs; built once per run in run.ts. */
export interface Context {
  config: Config;
  http: Http;
  checks: Checks;
  databus: Databus;
  plan: Plan;
  state: RunState;
  scope: Scope;
  log: Log;
}

export function newRunState(): RunState {
  return {
    accountAttempted: false,
    keyCreated: false,
    keyRevoked: false,
    accountDeleted: false,
    publishAttempted: false,
    files: new Map(),
    leftovers: [],
  };
}
