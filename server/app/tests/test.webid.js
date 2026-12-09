const { suite } = require('uvu');
const assert = require('uvu/assert');
const http = require('http');
const rp = require('./utils/rp');

const TestHarness = require('./utils/test-harness');
const test_account = require('./templates/test-account.json');
const master_account = require('./templates/master-account.json');

const test = suite('webid-tests');

/** @type {import('../../userdb')} */
let db;
let webIdServer;
let webIdUri;

// Serves a WebId document whose person links back to the test account
async function startWebIdServer() {
  const accountUri = `${process.env.DATABUS_RESOURCE_BASE_URL}/${test_account.ACCOUNT_NAME}`;
  webIdServer = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/turtle' });
    res.end(`<${webIdUri}> <http://xmlns.com/foaf/0.1/account> <${accountUri}> .\n`);
  });
  await new Promise(resolve => webIdServer.listen(0, '127.0.0.1', resolve));
  webIdUri = `http://127.0.0.1:${webIdServer.address().port}/webid.ttl#me`;
}

function webIdRequest(operation, query = '') {
  return rp({
    simple: false,
    headers: { 'x-api-key': test_account.APIKEY },
    resolveWithFullResponse: true,
    uri: `${process.env.DATABUS_RESOURCE_BASE_URL}/api/account/webid/${operation}?uri=${encodeURIComponent(webIdUri)}${query}`,
    method: 'POST',
  });
}

async function linkedWebIds() {
  const accounts = require('../common/queries/query-modules/accounts');
  const account = await accounts.getAccount(test_account.ACCOUNT_NAME);
  return account.webIds;
}

test.before(async () => {
  db = await TestHarness.standardBefore();
  await startWebIdServer();
});

test('Add WebId links it to the account of the API key', async () => {
  const response = await webIdRequest('add');
  assert.is(response.statusCode, 200, response.body);
  assert.ok((await linkedWebIds()).includes(webIdUri));
});

test('Adding the same WebId again returns 403', async () => {
  const response = await webIdRequest('add');
  assert.is(response.statusCode, 403);
  assert.match(response.body, 'already linked');
});

test('Remove WebId unlinks it from the account', async () => {
  const response = await webIdRequest('remove');
  assert.is(response.statusCode, 200);
  assert.not.ok((await linkedWebIds()).includes(webIdUri));
});

test('Remove WebId from an account of another user returns 403', async () => {
  const response = await webIdRequest('remove', `&accountName=${master_account.ACCOUNT_NAME}`);
  assert.is(response.statusCode, 403);
});

test.after(async () => {
  webIdServer.close();
  await TestHarness.standardAfter(db);
});

test.run();
