import test from 'node:test';
import assert from 'node:assert/strict';

import * as lifecycle from '../suites/lifecycle.ts';
import { startStub, emptySparql } from './stub-server.ts';
import type { Stub } from './stub-server.ts';
import { testContext } from './helpers.ts';
import type { Context } from '../lib/types.ts';

const { C } = lifecycle;

/**
 * A Databus that holds the run's published resources. Deleting one removes it from the
 * database; the search index follows unless staleSearch (the bug of #305).
 */
async function startDatabus(o: { search?: boolean; staleSearch?: boolean } = {}): Promise<{ stub: Stub; ctx: Context; searches: URLSearchParams[] }> {
  let ctx!: Context;
  const deleted = new Set<string>();
  const indexed = new Set<string>();
  const searches: URLSearchParams[] = [];
  const all = (): string[] => [ctx.plan.group, ctx.plan.artifactA, ctx.plan.artifactB, ...ctx.plan.versions.map((v) => v.uri)];
  const uriOf = (url: string | undefined): string => new URL(url ?? '/', stub.url).href.split('?')[0];
  const childrenOf = (uri: string): string[] => all().filter((u) => u.startsWith(`${uri}/`) && !deleted.has(u));

  const stub = await startStub({
    'POST /sparql': () => emptySparql(),
    'GET /api/search': (req) => {
      const params = new URL(req.url ?? '', stub.url).searchParams;
      searches.push(params);
      if (o.search === false) return { status: 200, headers: { 'content-type': 'application/json' }, body: { docs: [] } };
      const docs = [...indexed].map((id) => ({ id: [id], label: ['Smoke'] }));
      return { headers: { 'content-type': 'application/json' }, body: { docs } };
    },
    'DELETE *': (req) => {
      const uri = uriOf(req.url);
      if (childrenOf(uri).length > 0) return { status: 409 };
      deleted.add(uri);
      if (!o.staleSearch) indexed.delete(uri);
      return { status: 204 };
    },
    'GET *': (req) => (deleted.has(uriOf(req.url)) ? { status: 404 } : { body: '{}' }),
  });
  ctx = testContext(stub.url, { config: { indexTimeout: 0.5 } });
  ctx.http.setApiKey('test-api-key');
  for (const uri of all()) indexed.add(uri);
  return { stub, ctx, searches };
}

const published = [C.publishA1, C.publishA2, C.publishB1];
const status = (ctx: Context, name: string): string | undefined => ctx.checks.byName.get(name)?.status;
const error = (ctx: Context, name: string): string => ctx.checks.byName.get(name)?.error ?? '';

test('search: finds the published resources, filtered to the run account', async () => {
  const { stub, ctx, searches } = await startDatabus();
  try {
    for (const name of published) ctx.checks.record(name, 'PASS', Date.now());
    await lifecycle.read(ctx);
    assert.equal(status(ctx, C.searchFinds), 'PASS', error(ctx, C.searchFinds));
    assert.equal(searches[0].get('publisher'), ctx.plan.accountName);
  } finally {
    await stub.close();
  }
});

test('search: fails when search does not find the published resources', async () => {
  const { stub, ctx } = await startDatabus({ search: false });
  try {
    for (const name of published) ctx.checks.record(name, 'PASS', Date.now());
    await lifecycle.read(ctx);
    assert.equal(status(ctx, C.searchFinds), 'FAIL');
    assert.match(error(ctx, C.searchFinds), /search does not find .*smoke-a, smoke-b/);
  } finally {
    await stub.close();
  }
});

test('search: deleted resources leave the search index', async () => {
  const { stub, ctx } = await startDatabus();
  try {
    for (const name of [...published, C.searchFinds]) ctx.checks.record(name, 'PASS', Date.now());
    await lifecycle.remove(ctx);
    assert.equal(status(ctx, C.deleteGroup), 'PASS', error(ctx, C.deleteGroup));
    assert.equal(status(ctx, C.searchGone), 'PASS', error(ctx, C.searchGone));
  } finally {
    await stub.close();
  }
});

test('search: fails when deleted resources stay in the search index', async () => {
  const { stub, ctx } = await startDatabus({ staleSearch: true });
  try {
    for (const name of [...published, C.searchFinds]) ctx.checks.record(name, 'PASS', Date.now());
    await lifecycle.remove(ctx);
    assert.equal(status(ctx, C.deleteGroup), 'PASS', error(ctx, C.deleteGroup));
    assert.equal(status(ctx, C.searchGone), 'FAIL');
    assert.match(error(ctx, C.searchGone), /search still finds/);
  } finally {
    await stub.close();
  }
});

test('search: the gone check is skipped when search never found the resources', async () => {
  const { stub, ctx } = await startDatabus();
  try {
    for (const name of published) ctx.checks.record(name, 'PASS', Date.now());
    ctx.checks.record(C.searchFinds, 'FAIL', Date.now(), 'not found');
    await lifecycle.remove(ctx);
    assert.equal(status(ctx, C.searchGone), 'SKIPPED');
  } finally {
    await stub.close();
  }
});
