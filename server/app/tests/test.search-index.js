const { suite } = require('uvu');
const assert = require('uvu/assert');

const TestHarness = require('./utils/test-harness');

const test = suite('search-index');

const FIELDS = ['label', 'abstract', 'typeName', 'part', 'publisher', 'group'];

test('startup sends the search configuration, then rebuilds the index', async () => {
  const requests = await TestHarness.indexRequests();
  assert.ok(requests.length >= 2, 'the Databus sent no configuration and rebuild requests');

  assert.is(requests[0].route, '/api/config', 'the first request configures the search service');
  assert.is(requests[0].method, 'PUT');
  assert.is(requests[1].route, '/api/index/rebuild', 'the index is rebuilt after configuring');
});

test('the configuration uses the database SPARQL endpoint and defines all fields', async () => {
  const [config] = await TestHarness.indexRequests();
  const body = config.body;

  const endpoint = `${process.env.DATABUS_DATABASE_URL}/sparql`;
  assert.ok(body.includes(`sparqlEndpoint: ${endpoint}`), 'the data source is the database SPARQL endpoint');
  assert.not.ok(body.includes('${SPARQL_ENDPOINT}'), 'the placeholder is replaced');
  for (const field of FIELDS) {
    assert.ok(new RegExp(`^  ${field}:$`, 'm').test(body), `field ${field} is defined`);
  }
  assert.ok(body.includes('#VALUES#'), 'queries keep their #VALUES# placeholder');
});

test.run();
