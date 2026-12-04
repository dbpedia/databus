const { suite } = require('uvu');
const assert = require('uvu/assert');
const http = require('http');

const LookupClient = require('../indexing/lookup-client');

const test = suite('lookup-client');

/** Starts a server that answers every request with status and body; returns its URL and log. */
async function fakeLookup(status, body) {
  const requests = [];
  const server = http.createServer((req, res) => {
    let data = '';
    req.on('data', (c) => { data += c; });
    req.on('end', () => {
      requests.push({ method: req.method, url: req.url, type: req.headers['content-type'], body: data });
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(typeof body === 'string' ? body : JSON.stringify(body));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requests,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function rejection(promise) {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  assert.unreachable('expected a rejection');
}

test('configure sends the YAML with the endpoint filled in', async () => {
  const lookup = await fakeLookup(200, { configuration: {}, warnings: [] });
  try {
    await LookupClient.configure(lookup.url, 'http://db:8080/sparql');
    const [req] = lookup.requests;
    assert.is(req.method, 'PUT');
    assert.is(req.url, '/api/config');
    assert.is(req.type, 'application/yaml');
    assert.ok(req.body.includes('sparqlEndpoint: http://db:8080/sparql'));
    assert.not.ok(req.body.includes('${SPARQL_ENDPOINT}'));
  } finally {
    await lookup.close();
  }
});

test('configure fails with a version hint when /api/config does not exist', async () => {
  const lookup = await fakeLookup(404, 'not found');
  try {
    const err = await rejection(LookupClient.configure(lookup.url, 'http://db:8080/sparql'));
    assert.match(err.message, 'Lookup 1.2.0 or later');
    assert.match(err.message, lookup.url);
  } finally {
    await lookup.close();
  }
});

test('configure fails with the errors Lookup returns', async () => {
  const lookup = await fakeLookup(400, { errors: ['label[1]: the query must project exactly two variables'] });
  try {
    const err = await rejection(LookupClient.configure(lookup.url, 'http://db:8080/sparql'));
    assert.match(err.message, '400');
    assert.match(err.message, 'label[1]: the query must project exactly two variables');
  } finally {
    await lookup.close();
  }
});

test('configure fails when the search service URL is missing', async () => {
  const err = await rejection(LookupClient.configure(undefined, 'http://db:8080/sparql'));
  assert.match(err.message, 'LOOKUP_BASE_URL');
});

test('reindex sends only the resource URI as a form field', async () => {
  const lookup = await fakeLookup(200, { status: 'success' });
  try {
    await LookupClient.reindex(lookup.url, 'https://databus.example/alice/group');
    const [req] = lookup.requests;
    assert.is(req.method, 'POST');
    assert.is(req.url, '/api/index/run');
    assert.is(req.type, 'application/x-www-form-urlencoded');
    assert.is(req.body, 'values=https%3A%2F%2Fdatabus.example%2Falice%2Fgroup');
  } finally {
    await lookup.close();
  }
});

test.run();
