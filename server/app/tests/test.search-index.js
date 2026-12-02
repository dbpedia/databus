const { suite } = require('uvu');
const assert = require('uvu/assert');

const TestHarness = require('./utils/test-harness');

const test = suite('search-index');

test('startup clears the search index before rebuilding it', async () => {
  const requests = await TestHarness.indexRequests();
  assert.ok(requests.length > 0, 'the Databus sent no index requests');
  assert.is(requests[0].route, '/api/index/clear', 'the first index request clears the index');

  const firstRun = requests.findIndex(r => r.route === '/api/index/run');
  assert.ok(firstRun > 0, 'the index is rebuilt after clearing it');
  assert.is(requests[firstRun].values, null, 'the rebuild indexes everything, not one resource');
});

test.run();
