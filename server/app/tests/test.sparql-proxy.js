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

test('GET /sparql rejects updates (403)', async () => {
  const res = await rp({
    method: 'GET',
    uri: `${endpoint()}?query=${encodeURIComponent('INSERT DATA { <urn:a> <urn:b> <urn:c> }')}`,
    resolveWithFullResponse: true,
    simple: false,
  });
  assert.is(res.statusCode, 403);
});

test('GET /sparql fails closed on unparseable queries (400) and /system parameter tricks (403)', async () => {
  const pragmaRes = await rp({
    method: 'GET',
    uri: `${endpoint()}?query=${encodeURIComponent('DEFINE sql:log-enable 2 INSERT DATA { <urn:a> <urn:b> <urn:c> }')}`,
    resolveWithFullResponse: true,
    simple: false,
  });
  assert.is(pragmaRes.statusCode, 400);

  const trickRes = await rp({
    method: 'GET',
    uri: `${endpoint()}?query=${encodeURIComponent(ASK)}&up/systemdate=${encodeURIComponent('INSERT DATA { <urn:a> <urn:b> <urn:c> }')}`,
    resolveWithFullResponse: true,
    simple: false,
  });
  assert.is(trickRes.statusCode, 403);
});

test.run();
