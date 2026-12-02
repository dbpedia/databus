// Names, URIs and publish documents of the resources one smoke run creates:
//   <base>/smoke-<utc>-<hex>                          the run's own account
//          .../smoke-group/{smoke-a/{1.0.0,2.0.0}, smoke-b/1.0.0}

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { stamp } from './config.ts';
import { ACCOUNT_PREFIX } from './scope.ts';

const FIXTURE = path.join(import.meta.dirname, '..', 'fixtures', 'smoke-file.ttl');

const GROUP = 'smoke-group';
const KEY_NAME = 'smoke-test';

function accountName(now: Date = new Date()): string {
  return `${ACCOUNT_PREFIX}${stamp(now)}-${crypto.randomBytes(3).toString('hex')}`;
}

// Account names carry their creation time, so leftovers can be aged without extra metadata.
function accountCreatedAt(name: string): Date | null {
  const m = new RegExp(`^${ACCOUNT_PREFIX}(\\d{4})(\\d{2})(\\d{2})(\\d{2})(\\d{2})(\\d{2})-[0-9a-f]{6}$`).exec(name);
  if (!m) return null;
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]));
}

function fixtureFile(): { byteSize: number; sha256sum: string } {
  const bytes = fs.readFileSync(FIXTURE);
  return {
    byteSize: bytes.length,
    sha256sum: crypto.createHash('sha256').update(bytes).digest('hex'),
  };
}

export interface PlannedVersion {
  artifact: string;
  uri: string;
  name: string;
}

function createPlan(o: { baseUrl: string; accountName: string; downloadUrl: string }) {
  const account = `${o.baseUrl}/${o.accountName}`;
  const group = `${account}/${GROUP}`;
  const artifactA = `${group}/smoke-a`;
  const artifactB = `${group}/smoke-b`;
  const file = fixtureFile();

  const versions: [PlannedVersion, PlannedVersion, PlannedVersion] = [
    { artifact: artifactA, uri: `${artifactA}/1.0.0`, name: '1.0.0' },
    { artifact: artifactA, uri: `${artifactA}/2.0.0`, name: '2.0.0' },
    { artifact: artifactB, uri: `${artifactB}/1.0.0`, name: '1.0.0' },
  ];

  function publishDocument(version: PlannedVersion, { withGroup = false }: { withGroup?: boolean } = {}) {
    const graph: Record<string, unknown>[] = [];
    if (withGroup) {
      graph.push({
        '@id': group,
        '@type': 'Group',
        title: 'Databus smoke test',
        abstract: 'Temporary group created by the post-deployment smoke test.',
        description: 'Temporary group created by the post-deployment smoke test. It is deleted at the end of the run.',
      });
    }
    graph.push({
      '@id': version.artifact,
      '@type': 'Artifact',
      title: 'Smoke-test artifact',
      abstract: 'Temporary artifact created by the post-deployment smoke test.',
      description: 'Temporary artifact created by the post-deployment smoke test.',
    });
    graph.push({
      '@id': version.uri,
      '@type': 'Version',
      hasVersion: version.name,
      title: 'Smoke-test version',
      abstract: 'Temporary version created by the post-deployment smoke test.',
      description: 'Temporary version created by the post-deployment smoke test.',
      publisher: `${account}#this`,
      license: 'http://creativecommons.org/licenses/by/4.0/',
      distribution: [{
        '@type': 'Part',
        formatExtension: 'ttl',
        compression: 'none',
        downloadURL: o.downloadUrl,
        byteSize: file.byteSize,
        sha256sum: file.sha256sum,
      }],
    });
    return { '@context': `${o.baseUrl}/res/context.jsonld`, '@graph': graph };
  }

  return {
    accountName: o.accountName, keyName: KEY_NAME,
    account, group, artifactA, artifactB, versions, file,
    downloadUrl: o.downloadUrl,
    publishDocument,
  };
}

export type Plan = ReturnType<typeof createPlan>;

export { accountName, accountCreatedAt, createPlan, fixtureFile, FIXTURE, GROUP, KEY_NAME };
