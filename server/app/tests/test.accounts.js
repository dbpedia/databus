const { suite } = require('uvu');
const assert = require('uvu/assert');
const rp = require('./utils/rp');

const TestHarness = require('./utils/test-harness');
const DatabusUserTestUtils = require('./utils/userdb-utils');
const test_account = require('./templates/test-account.json');
const master_account = require('./templates/master-account.json');

const test = suite('account-tests');

/** @type {import('../../userdb')} */
let db;

test.before(async () => {
  db = await TestHarness.connectDb();
  await TestHarness.setupMaster(db);
  await TestHarness.deleteTestAccountIfExists();
});

test('GET non-existing account returns 404', async () => {
  await TestHarness.assertStatus({
    headers: { 'x-api-key': master_account.APIKEY, Accept: 'application/ld+json' },
    resolveWithFullResponse: true,
    uri: `${process.env.DATABUS_RESOURCE_BASE_URL}/${test_account.ACCOUNT_NAME}`,
    method: 'GET',
  }, 404);
});

test('CREATE account returns 200', async () => {
  const options = {
    headers: { 'x-api-key': master_account.APIKEY },
    resolveWithFullResponse: true,
    uri: `${process.env.DATABUS_RESOURCE_BASE_URL}/api/account/create`,
    method: 'POST',
    json: true,
    body: {
      name: test_account.ACCOUNT_NAME,
      label: 'Test Label',
    },
  };

  try {
    const response = await rp(options);
    assert.is(response.statusCode, 200);
    await DatabusUserTestUtils.insertApiKey(db, test_account);
  } catch (err) {
    console.error('Request failed:', {
      statusCode: err.statusCode,
      message: err.message,
      body: err.error
    });
    throw err;
  }
});

test('SEARCH account by label returns 200', async () => {
  const accountUri = `${process.env.DATABUS_RESOURCE_BASE_URL}/${test_account.ACCOUNT_NAME}`;
  await TestHarness.waitForSearchHit('Test Label', accountUri);
});

/** Ids of the accounts /api/search returns for a raw (already encoded) query string */
async function searchAccounts(rawQueryString) {
  const response = await rp({
    method: 'GET',
    uri: `${process.env.DATABUS_RESOURCE_BASE_URL}/api/search?${rawQueryString}&typeName=Account`,
    json: true,
    resolveWithFullResponse: true,
  });
  assert.is(response.statusCode, 200);
  return response.body.docs.map(doc => doc.id[0]);
}

test('SEARCH passes encoded special characters on to the search service', async () => {
  const accountUri = `${process.env.DATABUS_RESOURCE_BASE_URL}/${test_account.ACCOUNT_NAME}`;

  // an encoded & inside a value must not split it into a new parameter
  assert.ok((await searchAccounts('x=%26query%3Dnomatch&query=Test%20Label')).includes(accountUri));

  // & and # are part of the query, so it no longer matches "Test Label"
  assert.not.ok((await searchAccounts('query=Test%26Label')).includes(accountUri));
  assert.not.ok((await searchAccounts('query=%23Test')).includes(accountUri));
});

test('GET created account returns 200', async () => {
  await TestHarness.assertStatus({
    headers: { 'x-api-key': master_account.APIKEY, Accept: 'application/ld+json' },
    resolveWithFullResponse: true,
    uri: `${process.env.DATABUS_RESOURCE_BASE_URL}/${test_account.ACCOUNT_NAME}`,
    method: 'GET',
  }, 200);
});

test('UPDATE account returns 200', async () => {
  await TestHarness.assertStatus({
    headers: { 'x-api-key': master_account.APIKEY },
    resolveWithFullResponse: true,
    uri: `${process.env.DATABUS_RESOURCE_BASE_URL}/api/account/update`,
    method: 'POST',
    json: true,
    body: {
      accountName: test_account.ACCOUNT_NAME,
      label: 'Updated Label',
      status: 'active',
    },
  }, 200);
});

test('Cannot create API key for someone else', async () => {
  await TestHarness.assertStatus({
    uri: `${process.env.DATABUS_RESOURCE_BASE_URL}/api/account/api-key/create`,
    headers: { 'x-api-key': test_account.APIKEY },
    resolveWithFullResponse: true,
    method: 'POST',
    json: true,
    body: { accountName: 'janfo', keyname: 'testkey' },
  }, 403);
});

test('API key delete requires access to the account', async () => {
  await TestHarness.assertStatus({
    uri: `${process.env.DATABUS_RESOURCE_BASE_URL}/api/account/api-key/delete`,
    headers: { 'x-api-key': test_account.APIKEY },
    resolveWithFullResponse: true,
    method: 'POST',
    json: true,
    body: { accountName: master_account.ACCOUNT_NAME, keyname: master_account.KEYNAME },
  }, 403);

  // The key of the other account is untouched.
  assert.ok(await db.getApiKey(master_account.APIKEY));
});

test('API key create and delete tests', async () => {
  const createOptions = {
    uri: `${process.env.DATABUS_RESOURCE_BASE_URL}/api/account/api-key/create`,
    headers: { 'x-api-key': test_account.APIKEY },
    resolveWithFullResponse: true,
    method: 'POST',
    json: true,
    body: { accountName: test_account.ACCOUNT_NAME, keyname: 'testkey2' },
  };

  let response = await rp(createOptions);
  assert.is(response.statusCode, 200);

  try {
    await rp(createOptions);
    assert.unreachable('Creating already existing API key should fail');
  } catch (err) {
    assert.is(err.response?.statusCode, 400);
  }

  createOptions.uri = `${process.env.DATABUS_RESOURCE_BASE_URL}/api/account/api-key/delete`;
  response = await rp(createOptions);
  assert.is(response.statusCode, 200);

  response = await rp(createOptions);
  assert.is(response.statusCode, 204);
});

test('DELETE account returns 200 and 404 when deleting again', async () => {
  const options = {
    headers: { 'x-api-key': master_account.APIKEY },
    resolveWithFullResponse: true,
    uri: `${process.env.DATABUS_RESOURCE_BASE_URL}/api/account/delete`,
    method: 'POST',
    json: true,
    body: { accountName: test_account.ACCOUNT_NAME },
  };

  await rp(options);

  await TestHarness.assertStatus(options, 404);
});

test.after(async () => {
  await TestHarness.standardAfter(db);
});

test.run();
