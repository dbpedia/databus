const { suite } = require('uvu');
const assert = require('uvu/assert');
const rp = require('./utils/rp');

const test = suite('sparql-proxy');

const endpoint = () => `${process.env.DATABUS_RESOURCE_BASE_URL}/sparql`;
const ASK = 'ASK { ?s ?p ?o }';

test('GET /sparql?query= passes the endpoint answer through', async () => {
  const res = await rp({
    method: 'GET',
    uri: `${endpoint()}?query=${encodeURIComponent(ASK)}`,
    resolveWithFullResponse: true,
  });
  assert.is(res.statusCode, 200);
  assert.ok(res.headers['content-type'], 'the content type is passed on');
  assert.ok(res.body.length > 0, 'the body is passed on');
});

test('POST /sparql passes status, content type and body through', async () => {
  const res = await rp({
    method: 'POST',
    uri: endpoint(),
    form: { query: ASK },
    headers: { Accept: 'application/sparql-results+json' },
    resolveWithFullResponse: true,
  });
  assert.is(res.statusCode, 200);
  assert.match(res.headers['content-type'], /json/);
  assert.type(JSON.parse(res.body).boolean, 'boolean');
});

test('GET /sparql rejects updates (403)', async () => {
  const res = await rp({
    method: 'GET',
    uri: `${endpoint()}?query=${encodeURIComponent('INSERT DATA { <urn:a> <urn:b> <urn:c> }')}`,
    resolveWithFullResponse: true,
    simple: false,
  });
  assert.is(res.statusCode, 403);
});

test('POST /sparql rejects updates (403)', async () => {
  const res = await rp({
    method: 'POST',
    uri: endpoint(),
    form: { query: 'INSERT DATA { <urn:a> <urn:b> <urn:c> }' },
    resolveWithFullResponse: true,
    simple: false,
  });
  assert.is(res.statusCode, 403);
});

test.run();
