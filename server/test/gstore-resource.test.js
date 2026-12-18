const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const GstoreResource = require('../app/api/lib/gstore-resource');

test('save preserves a connection error without an HTTP response', async (t) => {
  const failure = new Error('ECONNREFUSED');
  t.mock.method(axios, 'post', async () => { throw failure; });
  t.mock.method(console, 'error', () => {});
  const resource = new GstoreResource('https://example.org/account/group', { title: 'Example' });
  await assert.rejects(resource.save(), (error) => error === failure);
});

test('save preserves an HTTP error with a response', async (t) => {
  const failure = Object.assign(new Error('Request failed'), { response: { data: 'Unavailable' } });
  t.mock.method(axios, 'post', async () => { throw failure; });
  t.mock.method(console, 'error', () => {});
  const resource = new GstoreResource('https://example.org/account/group', { title: 'Example' });
  await assert.rejects(resource.save(), (error) => error === failure);
});
