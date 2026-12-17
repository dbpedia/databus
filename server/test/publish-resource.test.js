const test = require('node:test');
const assert = require('node:assert/strict');
const jsonld = require('jsonld');
require('../app/common/utils/server-utils').setupRequireExtensions();
const publishResource = require('../app/api/lib/publish-resource');

test('unexpected publishing errors return a readable report', async (t) => {
  t.mock.method(jsonld, 'flatten', async () => { throw new Error('internal detail'); });
  t.mock.method(console, 'error', () => {});
  const response = {
    status(code) { this.code = code; return this; },
    json(body) { this.body = body; }
  };
  await publishResource(
    { query: {}, databus: { sub: 'user', accounts: [] }, body: {} },
    response, class {}, 'https://example.org/group'
  );
  assert.equal(response.code, 500);
  assert.equal(response.body.log[0].resource, 'https://example.org/group');
  assert.match(response.body.log[0].msg, /Publishing failed/);
  assert.doesNotMatch(JSON.stringify(response.body), /internal detail/);
});
