const { suite } = require('uvu');
const assert = require('uvu/assert');

const buildLookupSearchUrl = require('../common/utils/lookup-search-url');
const test = suite('lookup-search-url');

test('preserves reserved characters in decoded query values', () => {
  const values = ['100%', 'mappings&maxResults=1', '#x', 'r&d', 'C++'];
  for (const query of values) {
    const url = new URL(buildLookupSearchUrl('http://lookup:8082/', {
      query,
      format: 'JSON',
    }));
    assert.is(url.pathname, '/api/search');
    assert.is(url.searchParams.get('query'), query);
    assert.is(url.searchParams.get('format'), 'JSON');
    assert.is([...url.searchParams.keys()].filter((key) => key === 'maxResults').length, 0);
  }
});

test.run();
