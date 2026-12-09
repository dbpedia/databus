const { suite } = require('uvu');
const assert = require('uvu/assert');
const FileBrowserController = require('../../../public/js/components/file-browser/file-browser');

const test = suite('file-browser');

function file(name, size) {
  return {
    file: { value: 'https://databus.example.org/files/' + name },
    size: { value: String(size) },
  };
}

function setup() {
  const pending = new Map();
  const scope = { $root: {}, $apply() {} };
  const ctrl = new FileBrowserController(({ data }) => {
    const query = new URLSearchParams(data).get('query');
    return new Promise(resolve => pending.set(query, resolve));
  }, scope);
  ctrl.$onInit();
  return {
    ctrl,
    respond(query, bindings) {
      const resolve = [...pending].find(([key]) => key.includes(query))[1];
      resolve({ data: { results: { bindings } } });
    },
  };
}

test('a slower file query cannot replace the current facet results or totals', async () => {
  const { ctrl, respond } = setup();
  const older = ctrl.querySparql('all-files');
  const current = ctrl.querySparql('selected-facet');
  const selected = file('selected', 1024);

  respond('selected-facet', [selected]);
  await Promise.resolve();
  respond('<' + selected.file.value + '>', []);
  await current;

  const stale = file('stale', 512);
  respond('all-files', [stale, file('extra', 512)]);
  await Promise.resolve();
  if (ctrl.queryResult.bindings[0] === stale) {
    // Let the pre-fix implementation finish its extra download-count request.
    respond('<' + stale.file.value + '>', []);
  }
  await older;

  assert.equal(ctrl.queryResult.bindings, [selected]);
  assert.is(ctrl.queryResult.uriList, selected.file.value + '\n');
  assert.is(ctrl.numFiles, 1);
  assert.is(ctrl.totalSize, ctrl.formatUploadSize(1024));
});

test('a slower download-count response cannot change the current download total', async () => {
  const { ctrl, respond } = setup();
  const stale = file('stale', 512);
  const older = ctrl.querySparql('all-files');
  respond('all-files', [stale]);
  await Promise.resolve();

  const selected = file('selected', 0);
  const current = ctrl.querySparql('selected-facet');
  respond('selected-facet', [selected]);
  await Promise.resolve();
  respond('<' + selected.file.value + '>', [{ file: selected.file, count: { value: '3' } }]);
  await current;
  respond('<' + stale.file.value + '>', [{ file: stale.file, count: { value: '40' } }]);
  await older;

  assert.is(ctrl.totalDownloads, 3);
  assert.is(ctrl.queryResult.bindings[0].downloads, 3);
  assert.is(ctrl.isLoading, false);
});

test.run();
