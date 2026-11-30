const { suite } = require('uvu');
const assert = require('uvu/assert');
const AccountPageController = require('../../../public/js/page-controller/account-controller');

const test = suite('account-home-search');
const accountUri = 'http://localhost:3000/search-test';

function group(name, title) {
  return { uri: `${accountUri}/${name}`, name, title };
}

function artifact(parent, name, title, abstract) {
  return { uri: `${parent.uri}/${name}`, title, abstract };
}

async function loadAccount(groups, artifacts, versions = []) {
  const previousData = global.data;
  const previousWindow = global.window;
  const scope = { $watch() {} };
  const http = {
    get(path) {
      return Promise.resolve({
        data: path.startsWith('/app/account/content?') ? { groups, artifacts, versions } : []
      });
    }
  };

  try {
    global.data = { auth: { authenticated: false }, account: { accountName: 'search-test' } };
    global.window = { location: { pathname: '/search-test' } };
    AccountPageController(scope, http, {}, {}, { trustAsHtml: html => html });
    await Promise.resolve();
    return scope;
  } finally {
    global.data = previousData;
    global.window = previousWindow;
  }
}

function search(scope, query) {
  scope.homeSearch.input = query;
  scope.filterHome();
  return scope.homeTree.map(node => node.group.name);
}

test('exact group title or name comes first, followed by fuzzy groups in score order', async () => {
  const archive = group('archived-city-weather', 'Archived City Weather');
  const stations = group('city-weather-stations', 'City Weather Stations');
  const weather = group('city-weather', 'City Weather');
  const transit = group('transit', 'Public Transit');
  const scope = await loadAccount([archive, stations, transit, weather], []);

  assert.equal(search(scope, '  CITY WEATHER  '), [weather.name, stations.name, archive.name]);
  assert.equal(search(scope, 'city-weather'), [weather.name, stations.name, archive.name]);
  assert.is(scope.homeTree[0].segmentHtml, '<b>city-weather</b>');
});

test('partial artifact matches rank parents and stay under their own groups', async () => {
  const transit = group('transit', 'Public Transit');
  const ocean = group('ocean', 'Ocean Monitoring');
  const weak = group('archives', 'Archives');
  const strongest = artifact(ocean, 'measurements', 'Rainfall Data');
  const matching = artifact(ocean, 'notes', 'Daily Rainfall Notes');
  const unrelated = artifact(ocean, 'currents', 'Ocean Currents');
  const weaker = artifact(weak, 'bulletin', 'Archived Weekly Rainfall Bulletin');
  const abstractOnly = artifact(transit, 'delays', 'Transit Delays', 'Delays during rainfall.');
  const version = `${strongest.uri}/2024.02.01`;
  const scope = await loadAccount([transit, weak, ocean],
    [weaker, matching, unrelated, strongest, abstractOnly], [version]);

  assert.is(search(scope, 'rainfall')[0], ocean.name);
  assert.equal(scope.homeTree[0].artifacts.map(row => row.uri), [strongest.uri, matching.uri]);
  assert.is(scope.homeTree[0].artifacts[0].latestVersionUri, version);
  assert.equal(scope.homeTree.find(node => node.group === transit).artifacts.map(row => row.uri),
    [abstractOnly.uri]);
});

test('an exact artifact match ranks its parent above a fuzzy group match', async () => {
  const archive = group('archived-city-weather', 'Archived City Weather');
  const ocean = group('ocean', 'Ocean Monitoring');
  const weather = group('city-weather', 'City Weather');
  const exact = artifact(ocean, 'weather-records', 'City Weather');
  const fuzzy = artifact(ocean, 'bulletins', 'City Weather Bulletins');
  const scope = await loadAccount([archive, ocean, weather], [fuzzy, exact]);

  assert.equal(search(scope, 'city weather'), [weather.name, ocean.name, archive.name]);
  assert.equal(scope.homeTree[1].artifacts.map(row => row.uri), [exact.uri, fuzzy.uri]);
});

test('a typo retains relevant groups and hides groups without a match', async () => {
  const archive = group('archived-city-weather', 'Archived City Weather');
  const unrelated = group('museum', 'Museum Collections');
  const weather = group('city-weather', 'City Weather');
  const scope = await loadAccount([archive, unrelated, weather], []);

  assert.equal(search(scope, 'city wther'), [weather.name, archive.name]);
});

test('a group-only match retains its children and clearing the query restores input order', async () => {
  const transit = group('transit', 'Public Transit');
  const weather = group('city-weather', 'City Weather');
  const first = artifact(weather, 'wind', 'Wind Speed');
  const second = artifact(weather, 'rain', 'Rainfall');
  const scope = await loadAccount([transit, weather], [first, second]);

  assert.equal(search(scope, 'city weather'), [weather.name]);
  assert.equal(scope.homeTree[0].artifacts.map(row => row.uri), [first.uri, second.uri]);
  for (const query of ['', '   ']) {
    assert.equal(search(scope, query), [transit.name, weather.name]);
    assert.equal(scope.homeTree[1].artifacts.map(row => row.uri), [first.uri, second.uri]);
  }
});

test('a query with zero hits produces an empty tree', async () => {
  const weather = group('city-weather', 'City Weather');
  const scope = await loadAccount([weather], [artifact(weather, 'rain', 'Rainfall')]);

  assert.equal(search(scope, 'zzzz-no-match-277'), []);
});

test.run();
