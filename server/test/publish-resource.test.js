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

test('unexpected failures omit accumulated debug output', async (t) => {
  const uri = 'https://example.org/group';
  t.mock.method(jsonld, 'flatten', async () => [{ '@id': uri }]);
  t.mock.method(console, 'error', () => {});
  class FailingWriter {
    constructor(logger) { this.logger = logger; }
    async writeResource() {
      this.logger.debug(uri, 'intermediate result', { proof: 'sensitive intermediate' });
      throw new Error('internal failure');
    }
  }
  const response = {
    status(code) { this.code = code; return this; },
    json(body) { this.body = body; }
  };
  await publishResource({ query: { 'log-level': 'debug' }, databus: { sub: 'user', accounts: [] }, body: {} },
    response, FailingWriter, uri);
  assert.equal(response.code, 500);
  assert.equal(response.body.log.length, 1);
  assert.doesNotMatch(JSON.stringify(response.body), /sensitive intermediate|internal failure/);
});


test('server-side API errors omit internal graphs and debug entries', async (t) => {
  const ApiError = require('../app/common/utils/api-error');
  const uri = 'https://example.org/group';
  t.mock.method(jsonld, 'flatten', async () => [{ '@id': uri }]);
  t.mock.method(console, 'error', () => {});
  class FailingWriter {
    constructor(logger) { this.logger = logger; }
    async writeResource() {
      this.logger.debug(uri, 'intermediate', { secret: 'private graph' });
      throw new ApiError(500, uri, 'internal database detail', { secret: 'private graph' });
    }
  }
  const response = {
    status(code) { this.code = code; return this; },
    json(body) { this.body = body; }
  };
  await publishResource({ query: { 'log-level': 'debug' }, databus: { sub: 'user', accounts: [] }, body: {} },
    response, FailingWriter, uri);
  assert.equal(response.code, 500);
  assert.equal(response.body.log.length, 1);
  assert.doesNotMatch(JSON.stringify(response.body), /private graph|internal database detail/);
});
