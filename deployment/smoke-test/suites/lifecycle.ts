// Publish -> read back (JSON-LD and SPARQL) -> delete bottom-up.
// Deletion does not cascade: a group or artifact with children answers 409.

import { poll, expectStatus, is2xx } from '../lib/databus.ts';
import type { Context } from '../lib/types.ts';
import type { Plan, PlannedVersion } from '../lib/resources.ts';

const C = {
  publishA1: 'Publish group with artifact A version 1.0.0',
  publishA2: 'Publish version 2.0.0 of artifact A',
  publishB1: 'Publish artifact B with version 1.0.0',
  groupLists: 'Group lists artifacts A and B',
  artifactLists: 'Artifact A lists versions 1.0.0 and 2.0.0',
  distribution: (v: string) => `Version ${v} has the published distribution`,
  sparqlVersions: 'SPARQL returns exactly 1.0.0 and 2.0.0 of artifact A',
  sparqlAll: 'SPARQL returns all published resources',
  deleteV1: 'Delete version 1.0.0 of artifact A',
  artifact409: 'Deleting non-empty artifact A is refused (409)',
  deleteA: 'Delete version 2.0.0 and artifact A',
  group409: 'Deleting non-empty group is refused (409)',
  deleteGroup: 'Delete artifact B and the group',
  searchFinds: 'Search finds the published group, artifacts and versions',
  searchGone: 'Search no longer finds the deleted resources',
};

const short = (plan: Plan, uri: string): string => uri.slice(plan.group.length + 1) || uri;
const publishPath = '/api/publish?fetch-file-properties=false';

async function publish({ http, checks, plan, state, config, prerequisites = [] }: Context & { prerequisites?: string[] }): Promise<boolean> {
  checks.setPhase('publish');
  const [a1, a2, b1] = plan.versions;

  const send = async (version: PlannedVersion, withGroup: boolean): Promise<void> => {
    state.publishAttempted = true;
    const res = await http.request('POST', publishPath, {
      auth: 'key',
      body: plan.publishDocument(version, { withGroup }),
    });
    if (!is2xx(res.status)) expectStatus(res, 200, `publish <${version.uri}>`);
  };

  await checks.run(C.publishA1, () => send(a1, true), { dependsOn: prerequisites });
  await checks.run(C.publishA2, () => send(a2, false), { dependsOn: [C.publishA1] });
  await checks.run(C.publishB1, () => send(b1, false), { dependsOn: [C.publishA1] });

  if (config.failAfter === 'publish') {
    await checks.run('Forced failure after publish (SMOKE_TEST_FAIL_AFTER=publish)', async () => {
      throw new Error('failing on purpose to test cleanup');
    });
    return false;
  }
  return true;
}

// Walks a JSON-LD document and yields every object node.
type JsonNode = Record<string, unknown>;

function* nodes(value: unknown): Generator<JsonNode> {
  if (Array.isArray(value)) {
    for (const v of value) yield* nodes(v);
  } else if (value && typeof value === 'object') {
    yield value as JsonNode;
    for (const v of Object.values(value)) yield* nodes(v);
  }
}

const idOf = (v: unknown): unknown => (v && typeof v === 'object' ? (v as JsonNode)['@id'] : v);
const valueOf = (v: unknown): unknown => (v && typeof v === 'object' ? (v as JsonNode)['@value'] ?? (v as JsonNode)['@id'] : v);
const field = (node: JsonNode, name: string): unknown => {
  const key = Object.keys(node).find((k) => k === name || k.endsWith(`:${name}`) || k.endsWith(`#${name}`));
  return key === undefined ? undefined : node[key];
};

async function read({ checks, plan, state, config, databus }: Context): Promise<void> {
  checks.setPhase('read');
  const [a1, a2, b1] = plan.versions;
  const timeout = config.indexTimeout * 1000;

  const expectListed = async (uri: string, children: string[]): Promise<void> => {
    await poll(async () => {
      const res = await databus.getLd(uri);
      expectStatus(res, 200, `GET <${uri}>`);
      const missing = children.filter((child) => !res.text.includes(`"${child}"`));
      if (missing.length > 0) {
        throw new Error(`<${short(plan, uri)}> does not list ${missing.map((m) => `<${short(plan, m)}>`).join(', ')}`);
      }
    }, timeout);
  };

  await checks.run(C.groupLists, () => expectListed(plan.group, [plan.artifactA, plan.artifactB]),
    { dependsOn: [C.publishA1, C.publishB1] });
  await checks.run(C.artifactLists, () => expectListed(plan.artifactA, [a1.uri, a2.uri]),
    { dependsOn: [C.publishA1, C.publishA2] });

  const publishedBy = new Map<string, string>([[a1.uri, C.publishA1], [a2.uri, C.publishA2], [b1.uri, C.publishB1]]);
  for (const version of plan.versions) {
    await checks.run(C.distribution(short(plan, version.uri)), async () => {
      await poll(async () => {
        const res = await databus.getLd(version.uri);
        expectStatus(res, 200, `GET <${version.uri}>`);
        const part = [...nodes(res.json())].find((n) => idOf(field(n, 'downloadURL')) === plan.downloadUrl);
        if (!part) throw new Error(`no distribution with downloadURL <${plan.downloadUrl}>`);
        const sha = valueOf(field(part, 'sha256sum'));
        const format = valueOf(field(part, 'formatExtension'));
        if (sha !== plan.file.sha256sum) throw new Error(`sha256sum is ${sha}, expected ${plan.file.sha256sum}`);
        if (format !== 'ttl') throw new Error(`formatExtension is ${format}, expected ttl`);
        const file = idOf(field(part, 'file'));
        if (typeof file !== 'string' || !file.startsWith(`${version.uri}/`)) throw new Error(`distribution has no file URI under <${version.uri}>`);
        state.files.set(version.uri, file);
      }, timeout);
    }, { dependsOn: [publishedBy.get(version.uri) ?? C.publishA1] });
  }

  checks.setPhase('sparql');
  await checks.run(C.sparqlVersions, () => poll(async () => {
    const found = await databus.versionsOf(plan.artifactA);
    const expected = [a1.uri, a2.uri].sort();
    if (JSON.stringify(found) !== JSON.stringify(expected)) {
      throw new Error(`found [${found.map((u) => short(plan, u)).join(', ')}], expected [1.0.0, 2.0.0]`);
    }
  }, timeout), { dependsOn: [C.publishA1, C.publishA2] });

  await checks.run(C.sparqlAll, () => poll(async () => {
    const found = new Set((await databus.resourcesUnder(plan.group)).map((r) => r.uri));
    const expected = [plan.group, plan.artifactA, plan.artifactB, ...plan.versions.map((v) => v.uri)];
    const missing = expected.filter((uri) => !found.has(uri));
    if (missing.length > 0) throw new Error(`missing: ${missing.map((u) => short(plan, u)).join(', ')}`);
  }, timeout), { dependsOn: [C.publishA1, C.publishA2, C.publishB1] });

  checks.setPhase('search');
  await checks.run(C.searchFinds, () => poll(async () => {
    const found = new Set(await databus.searchUnder(plan.group, plan.accountName));
    const expected = [plan.group, plan.artifactA, plan.artifactB, ...plan.versions.map((v) => v.uri)];
    const missing = expected.filter((uri) => !found.has(uri));
    if (missing.length > 0) throw new Error(`search does not find ${missing.map((u) => short(plan, u)).join(', ')}`);
  }, timeout), { dependsOn: [C.publishA1, C.publishA2, C.publishB1] });
}

async function remove({ checks, plan, config, databus }: Context): Promise<void> {
  checks.setPhase('delete');
  const [a1, a2, b1] = plan.versions;
  const timeout = config.indexTimeout * 1000;
  const published = [C.publishA1, C.publishA2, C.publishB1];

  const deleteOk = async (uri: string): Promise<void> => {
    // An artifact or group may still look non-empty for a moment after its children were deleted.
    await poll(async () => {
      const res = await databus.del(uri);
      if (!is2xx(res.status)) expectStatus(res, 204, `DELETE <${short(plan, uri)}>`);
    }, timeout);
  };

  await checks.run(C.deleteV1, async () => {
    await deleteOk(a1.uri);
    await poll(async () => {
      await databus.expectExists(a1.uri, false);
      await databus.expectExists(a2.uri, true);
      const versions = await databus.versionsOf(plan.artifactA);
      if (versions.includes(a1.uri)) throw new Error('SPARQL still returns 1.0.0 of artifact A');
    }, timeout);
  }, { dependsOn: published });

  await checks.run(C.artifact409, async () => {
    const res = await databus.del(plan.artifactA);
    expectStatus(res, 409, `DELETE <${short(plan, plan.artifactA)}> with 2.0.0 still present`);
    await databus.expectExists(plan.artifactA, true);
    await databus.expectExists(a2.uri, true);
  }, { dependsOn: [C.deleteV1] });

  await checks.run(C.deleteA, async () => {
    await deleteOk(a2.uri);
    await deleteOk(plan.artifactA);
    await poll(async () => {
      await databus.expectExists(plan.artifactA, false);
      await databus.expectExists(a2.uri, false);
      const left = (await databus.resourcesUnder(plan.group)).filter((r) => r.uri.startsWith(plan.artifactA));
      if (left.length > 0) throw new Error(`SPARQL still returns ${left.map((r) => short(plan, r.uri)).join(', ')}`);
      await databus.expectExists(plan.artifactB, true);
    }, timeout);
  }, { dependsOn: [C.deleteV1] });

  await checks.run(C.group409, async () => {
    const res = await databus.del(plan.group);
    expectStatus(res, 409, `DELETE group with artifact B still present`);
    await databus.expectExists(plan.group, true);
  }, { dependsOn: published });

  await checks.run(C.deleteGroup, async () => {
    await deleteOk(b1.uri);
    await deleteOk(plan.artifactB);
    await deleteOk(plan.group);
    await poll(async () => {
      await databus.expectExists(plan.group, false);
      const left = await databus.resourcesUnder(plan.group);
      if (left.length > 0) throw new Error(`SPARQL still returns ${left.map((r) => short(plan, r.uri)).join(', ')}`);
    }, timeout);
  }, { dependsOn: [C.deleteA, C.group409] });

  // Deleted resources must also leave the search index, not only the database (#305).
  // Depends on searchFinds, so it cannot pass just because search finds nothing at all.
  await checks.run(C.searchGone, () => poll(async () => {
    const left = await databus.searchUnder(plan.group, plan.accountName);
    if (left.length > 0) throw new Error(`search still finds ${left.map((u) => short(plan, u)).join(', ')}`);
  }, timeout), { dependsOn: [C.deleteGroup, C.searchFinds] });
}

export { publish, read, remove, C, nodes, field };
