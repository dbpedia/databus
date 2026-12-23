const { rejects } = require('node:assert/strict');
const { Store } = require('oxigraph');
const { suite } = require('uvu');
const assert = require('uvu/assert');
const exec = require('../common/execute-query');
const ServerUtils = require('../common/utils/server-utils');
const UriUtils = require('../common/utils/uri-utils');
const dataid = require('../common/queries/query-modules/dataid');
const pages = require('../common/queries/query-modules/pages');

ServerUtils.setupRequireExtensions();

const test = suite('group-artifacts');
const groupUri = UriUtils.createResourceUri(['bench', 'group']);
const prefixes = `
  @prefix databus: <https://dataid.dbpedia.org/databus#> .
  @prefix dct: <http://purl.org/dc/terms/> .
  @prefix dcat: <http://www.w3.org/ns/dcat#> .
`;

async function withStore(graphs, queryBudget, run) {
  const store = new Store();
  store.load(prefixes + graphs, { format: 'application/trig' });
  const original = exec.executeSelect;
  let queries = 0;
  exec.executeSelect = async (query) => {
    assert.ok(++queries <= queryBudget, 'A group lookup must not send queries per artifact');
    // The legacy single-artifact query uses Virtuoso's shorthand SELECT alias syntax.
    const rows = store.query(query.replace('?artifact as ?uri', '(?artifact AS ?uri)'));
    return rows.map(row => Object.fromEntries(
      Array.from(row, ([key, term]) => [key, term.value])
    ));
  };

  try {
    return await run();
  } finally {
    exec.executeSelect = original;
  }
}

function versionGraph(uri, version) {
  const dataset = `${uri}/${version}`;
  return `
    <${dataset}/dataid.jsonld> {
      <${dataset}> databus:artifact <${uri}>; databus:group <${groupUri}>;
        dct:hasVersion "${version}"; dct:title "Release ${version} of ${uri}";
        dct:abstract "Release abstract"; dct:description "Release description";
        dct:issued "2025-01-01"; dct:license <https://example.org/license>;
        databus:attribution <https://example.org/publisher>;
        dcat:distribution <${dataset}#csv> .
      <${dataset}#csv> dct:hasVersion "${version}"; databus:formatExtension "csv";
        databus:compression "none" .
    }
  `;
}

test('loads 5,000 artifacts and their latest versions within a fixed query budget', async () => {
  const uri = `${groupUri}/artifact-1234`;
  const graphs = Array.from({ length: 5000 }, (_, index) => {
    const artifact = `${groupUri}/artifact-${index}`;
    return `
      <${artifact}/metadata.jsonld> {
        <${artifact}> a databus:Artifact; databus:group <${groupUri}>;
          dct:title "Artifact ${index}" .
      }
      ${versionGraph(artifact, '2025.01.01')}
    `;
  }).join('');
  const artifacts = await withStore(graphs + versionGraph(uri, '2024.01.01'), 2,
    () => dataid.getArtifactsByGroup('bench', 'group'));

  assert.is(artifacts.length, 5000);
  const uris = artifacts.map(artifact => artifact.uri);
  assert.is(new Set(uris).size, 5000);
  assert.equal(uris, [...uris].sort());
  assert.ok(artifacts.every(artifact => artifact.latestVersion === '2025.01.01'));
  assert.equal(artifacts.find(artifact => artifact.uri === uri), {
    uri,
    title: 'Artifact 1234',
    latestVersion: '2025.01.01',
    latestVersionTitle: `Release 2025.01.01 of ${uri}`,
    latestVersionAbstract: 'Release abstract',
    latestVersionDescription: 'Release description',
    latestVersionDate: '2025-01-01',
    latestVersionLicense: 'https://example.org/license',
    latestVersionAttribution: 'https://example.org/publisher',
    group: groupUri,
    name: 'artifact-1234',
    groupName: 'group',
  });
});

test('keeps metadata-only artifacts, deduplicates named graphs and excludes other groups', async () => {
  const uri = `${groupUri}/artifact`;
  const triples = `<${uri}> a databus:Artifact; databus:group <${groupUri}>; dct:title "Artifact" .`;
  const graphs = `
    <urn:metadata> { ${triples} }
    <urn:duplicate> { ${triples} }
    <urn:other> { <${groupUri}-other/artifact> a databus:Artifact; databus:group <${groupUri}-other> . }
  `;
  const artifacts = await withStore(graphs, 2, () => dataid.getArtifactsByGroup('bench', 'group'));

  assert.equal(artifacts, [{ uri, title: 'Artifact', name: 'artifact', groupName: null }]);
});

test('group facets include published values from all versions', async () => {
  const uri = `${groupUri}/artifact`;
  const graphs = versionGraph(uri, '2024.01.01') + versionGraph(uri, '2025.01.01');
  const facets = await withStore(graphs, 1, () => pages.getGroupFacets(groupUri));
  const databus = 'https://dataid.dbpedia.org/databus#';

  assert.equal(facets[databus + 'artifact'].values, [uri]);
  assert.equal(facets['http://purl.org/dc/terms/hasVersion'].values.sort(), ['2024.01.01', '2025.01.01']);
  assert.equal(facets[databus + 'formatExtension'].values, ['csv']);
  assert.equal(facets[databus + 'compression'].values, ['none']);
});

test('an empty group returns an empty array', async () => {
  assert.equal(await withStore('', 2, () => dataid.getArtifactsByGroup('bench', 'group')), []);
});

test('a failed SPARQL lookup is not returned as an empty group', async () => {
  const original = exec.executeSelect;
  exec.executeSelect = async () => null;
  try {
    await rejects(dataid.getArtifactsByGroup('bench', 'group'));
  } finally {
    exec.executeSelect = original;
  }
});

test.run();
