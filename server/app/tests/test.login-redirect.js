const { suite } = require('uvu');
const assert = require('uvu/assert');
const rp = require('request-promise');

const TestHarness = require('./utils/test-harness');
const ServerUtils = require('../common/utils/server-utils');
const master_account = require('./templates/master-account.json');

const test = suite('login-redirect');

const baseUrl = () => process.env.DATABUS_RESOURCE_BASE_URL;

/** The Databus base URL with http and https swapped, i.e. a different origin */
const otherScheme = (url) =>
  url.startsWith('https:') ? url.replace(/^https:/, 'http:') : url.replace(/^http:/, 'https:');

/** @type {import('../../userdb')} */
let db;

test.before(async () => {
  db = await TestHarness.connectDb();
  await TestHarness.setupMaster(db);
});

/** Calls a route without following the redirect and returns the response */
function get(path, headers = {}) {
  return rp({
    method: 'GET',
    uri: `${baseUrl()}${path}`,
    headers,
    followRedirect: false,
    resolveWithFullResponse: true,
    simple: false,
  });
}

const login = (query = '') =>
  get(`/app/login${query}`, { 'x-api-key': master_account.APIKEY });

const logout = (query = '') => get(`/app/logout${query}`);

// --- ServerUtils.safeRedirectUrl ---

test('safeRedirectUrl falls back to / when the value is missing or empty', () => {
  assert.is(ServerUtils.safeRedirectUrl(undefined), '/');
  assert.is(ServerUtils.safeRedirectUrl(null), '/');
  assert.is(ServerUtils.safeRedirectUrl(''), '/');
  assert.is(ServerUtils.safeRedirectUrl('undefined'), '/');
  assert.is(ServerUtils.safeRedirectUrl(['/a', '/b']), '/');
});

test('safeRedirectUrl keeps relative paths', () => {
  assert.is(ServerUtils.safeRedirectUrl('/'), '/');
  assert.is(ServerUtils.safeRedirectUrl('/account/group?x=1#top'), '/account/group?x=1#top');
  assert.is(ServerUtils.safeRedirectUrl(encodeURIComponent('/account/group')), '/account/group');
});

test('safeRedirectUrl keeps absolute URLs on the Databus origin', () => {
  const own = `${baseUrl()}/account/group`;
  assert.is(ServerUtils.safeRedirectUrl(own), own);
  assert.is(ServerUtils.safeRedirectUrl(encodeURIComponent(own)), own);
});

test('safeRedirectUrl rejects other origins and protocol tricks', () => {
  const rejected = [
    'https://evil.example',
    'https://evil.example/path',
    '//evil.example',
    '/\\evil.example',
    '\\\\evil.example',
    '/\t/evil.example',
    'javascript:alert(1)',
    'data:text/html,hi',
    'account/group',
    `${baseUrl()}.evil.example/`,
    `${baseUrl()}@evil.example/`,
    otherScheme(baseUrl()),
    encodeURIComponent('https://evil.example'),
  ];
  for (const value of rejected) {
    assert.is(ServerUtils.safeRedirectUrl(value), '/', `expected ${value} to be rejected`);
  }
});

test('safeRedirectUrl does not throw on malformed percent encoding', () => {
  assert.is(ServerUtils.safeRedirectUrl('/100%'), '/100%');
  assert.is(ServerUtils.safeRedirectUrl('%E0%A4%A'), '/');
});

// --- GET /app/login ---

test('GET /app/login without redirectUrl redirects to /', async () => {
  const res = await login();
  assert.is(res.statusCode, 302);
  assert.is(res.headers.location, '/');
});

test('GET /app/login with an external redirectUrl redirects to /', async () => {
  const res = await login(`?redirectUrl=${encodeURIComponent('https://evil.example')}`);
  assert.is(res.statusCode, 302);
  assert.is(res.headers.location, '/');
});

test('GET /app/login with a protocol-relative redirectUrl redirects to /', async () => {
  const res = await login(`?redirectUrl=${encodeURIComponent('//evil.example')}`);
  assert.is(res.statusCode, 302);
  assert.is(res.headers.location, '/');
});

test('GET /app/login with a relative redirectUrl redirects to that path', async () => {
  const res = await login(`?redirectUrl=${encodeURIComponent('/some/page?a=1')}`);
  assert.is(res.statusCode, 302);
  assert.is(res.headers.location, '/some/page?a=1');
});

test('GET /app/login with a same-origin absolute redirectUrl redirects to it', async () => {
  const target = `${baseUrl()}/some/page`;
  const res = await login(`?redirectUrl=${encodeURIComponent(target)}`);
  assert.is(res.statusCode, 302);
  assert.is(res.headers.location, target);
});

// --- GET /app/logout (not logged in) ---

test('GET /app/logout without redirectUrl redirects to /', async () => {
  const res = await logout();
  assert.is(res.statusCode, 302);
  assert.is(res.headers.location, '/');
});

test('GET /app/logout with an external redirectUrl redirects to /', async () => {
  const res = await logout(`?redirectUrl=${encodeURIComponent('https://evil.example')}`);
  assert.is(res.statusCode, 302);
  assert.is(res.headers.location, '/');
});

test('GET /app/logout with a relative redirectUrl redirects to that path', async () => {
  const res = await logout(`?redirectUrl=${encodeURIComponent('/some/page')}`);
  assert.is(res.statusCode, 302);
  assert.is(res.headers.location, '/some/page');
});

test.run();
