// Writes report.json and report.md, and appends the Markdown to $GITHUB_STEP_SUMMARY when set.

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Checks, CheckResult } from './checks.ts';

export interface Report {
  target: string;
  environment: string;
  databusVersion: string;
  startedAt: string;
  finishedAt: string;
  status: 'PASS' | 'FAIL';
  checks: CheckResult[];
  leftovers: string[];
}

function buildReport(run: {
  target: string;
  environment: string;
  databusVersion: string;
  startedAt: Date;
  finishedAt: Date;
  checks: Checks;
  leftovers?: string[];
}): Report {
  return {
    target: run.target,
    environment: run.environment,
    databusVersion: run.databusVersion || 'unknown',
    startedAt: run.startedAt.toISOString(),
    finishedAt: run.finishedAt.toISOString(),
    status: run.checks.status,
    checks: run.checks.results,
    leftovers: run.leftovers || [],
  };
}

const cell = (text: unknown): string => String(text ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');

function toMarkdown(report: Report): string {
  const counts = { PASS: 0, FAIL: 0, SKIPPED: 0 };
  for (const c of report.checks) counts[c.status]++;
  const lines = [
    `# Databus smoke test: ${report.status === 'PASS' ? '✅ PASS' : '❌ FAIL'}`,
    '',
    `| | |`,
    `|---|---|`,
    `| Target | ${cell(report.target)} |`,
    `| Environment | ${cell(report.environment)} |`,
    `| Databus version | ${cell(report.databusVersion)} |`,
    `| Started (UTC) | ${report.startedAt} |`,
    `| Finished (UTC) | ${report.finishedAt} |`,
    `| Checks | ${counts.PASS} passed, ${counts.FAIL} failed, ${counts.SKIPPED} skipped |`,
    '',
    '| Phase | Check | Result | Duration | Details |',
    '|---|---|---|---|---|',
  ];
  for (const c of report.checks) {
    lines.push(`| ${cell(c.phase)} | ${cell(c.name)} | ${c.status} | ${(c.durationMs / 1000).toFixed(1)}s | ${cell(c.error)} |`);
  }
  if (report.leftovers.length > 0) {
    lines.push('', '## Leftover resources', '', 'These test resources could not be removed. The next run removes them once they are older than SMOKE_TEST_STALE_MINUTES.', '');
    for (const uri of report.leftovers) lines.push(`- <${uri}>`);
  }
  return lines.join('\n') + '\n';
}

/** Writes both files and returns their paths. */
function writeReport(
  report: Report,
  dir: string,
  redact: (text: string) => string,
  env: Record<string, string | undefined> = process.env,
): { json: string; markdown: string } {
  fs.mkdirSync(dir, { recursive: true });
  const json = path.join(dir, 'report.json');
  const markdown = path.join(dir, 'report.md');
  const md = redact(toMarkdown(report));
  fs.writeFileSync(json, redact(JSON.stringify(report, null, 2)) + '\n');
  fs.writeFileSync(markdown, md);
  if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, md);
  return { json, markdown };
}

export { buildReport, toMarkdown, writeReport };
