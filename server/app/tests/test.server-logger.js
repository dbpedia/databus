const { suite } = require('uvu');
const assert = require('uvu/assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  ServerLogger,
  RotatingFileSink,
  normalizeLevel,
  normalizeFormat,
} = require('../common/server-logger');

const test = suite('server-logger');

function createMockSink() {
  const stdout = [];
  const stderr = [];
  return {
    stdout,
    stderr,
    sink: {
      log: (line) => stdout.push(line),
      error: (line) => stderr.push(line),
    },
  };
}

test('normalizeLevel handles case, aliases, and invalid values', () => {
  assert.is(normalizeLevel('DEBUG'), 'debug');
  assert.is(normalizeLevel('  Warn '), 'warn');
  assert.is(normalizeLevel('warning'), 'warn');
  assert.is(normalizeLevel('off'), 'silent');
  assert.is(normalizeLevel('none'), 'silent');
  assert.is(normalizeLevel('unknown-level'), 'info');
  assert.is(normalizeLevel(undefined), 'info');
});

test('normalizeFormat defaults to text and accepts json', () => {
  assert.is(normalizeFormat('json'), 'json');
  assert.is(normalizeFormat(' JSON '), 'json');
  assert.is(normalizeFormat('text'), 'text');
  assert.is(normalizeFormat('invalid'), 'text');
  assert.is(normalizeFormat(undefined), 'text');
});

test('level filtering routes stdout/stderr and suppresses lower levels', () => {
  const { stdout, stderr, sink } = createMockSink();
  const logger = new ServerLogger({
    component: 'init',
    level: 'warn',
    format: 'text',
    processLabel: 'master:100',
    sink,
  });

  logger.debug('hidden debug');
  logger.info('hidden info');
  logger.warn('visible warn');
  logger.error('visible error');

  assert.is(stdout.length, 0);
  assert.is(stderr.length, 2);
  assert.ok(stderr[0].includes('[WARN] [master:100] [init] visible warn'));
  assert.ok(stderr[1].includes('[ERROR] [master:100] [init] visible error'));
});

test('silent level suppresses all log output', () => {
  const { stdout, stderr, sink } = createMockSink();
  const logger = new ServerLogger({ level: 'silent', sink });

  logger.debug('d');
  logger.info('i');
  logger.warn('w');
  logger.error('e');

  assert.is(stdout.length, 0);
  assert.is(stderr.length, 0);
});

test('json format emits valid structured JSON with error details', () => {
  const { stdout, stderr, sink } = createMockSink();
  const logger = new ServerLogger({
    component: 'indexing',
    level: 'debug',
    format: 'json',
    processLabel: 'worker:42',
    sink,
  });

  logger.info('Search index rebuilt', { written: 5 });
  logger.error('Failed to reindex', new Error('boom'));

  assert.is(stdout.length, 1);
  assert.is(stderr.length, 1);

  const infoEntry = JSON.parse(stdout[0]);
  assert.is(infoEntry.level, 'info');
  assert.is(infoEntry.process, 'worker:42');
  assert.is(infoEntry.component, 'indexing');
  assert.is(infoEntry.message, 'Search index rebuilt');
  assert.equal(infoEntry.meta, { written: 5 });
  assert.ok(!Number.isNaN(Date.parse(infoEntry.timestamp)));

  const errorEntry = JSON.parse(stderr[0]);
  assert.is(errorEntry.level, 'error');
  assert.is(errorEntry.component, 'indexing');
  assert.is(errorEntry.message, 'Failed to reindex');
  assert.is(errorEntry.meta.name, 'Error');
  assert.is(errorEntry.meta.message, 'boom');
  assert.ok(errorEntry.meta.stack.includes('boom'));
});

test('shared non-cyclic references serialize in full while true cycles become [Circular]', () => {
  const { stdout, sink } = createMockSink();
  const logger = new ServerLogger({ level: 'info', format: 'json', processLabel: 'worker:1', sink });

  const shared = { x: 1 };
  const cyclic = { name: 'node' };
  cyclic.self = cyclic;

  logger.info('shared', { p: shared, q: shared });
  logger.info('cycle', cyclic);

  const sharedEntry = JSON.parse(stdout[0]);
  assert.equal(sharedEntry.meta, { p: { x: 1 }, q: { x: 1 } });

  const cycleEntry = JSON.parse(stdout[1]);
  assert.equal(cycleEntry.meta, { name: 'node', self: '[Circular]' });
});

test('child logger inherits configuration and overrides component', () => {
  const { stdout, sink } = createMockSink();
  const parent = new ServerLogger({ level: 'info', format: 'text', processLabel: 'master:1', sink });
  const child = parent.child('metrics');

  child.info('Metrics server ready');
  assert.is(stdout.length, 1);
  assert.ok(stdout[0].includes('[INFO] [master:1] [metrics] Metrics server ready'));
});

test('resolveHttpLogConfig honors formats, validates unknown values, and preserves 0 responseTimeMs', () => {
  assert.equal(ServerLogger.resolveHttpLogConfig({}), { enabled: true, format: 'dev' });
  assert.equal(ServerLogger.resolveHttpLogConfig({ DATABUS_HTTP_LOG_FORMAT: 'combined' }), { enabled: true, format: 'combined' });
  assert.equal(ServerLogger.resolveHttpLogConfig({ DATABUS_HTTP_LOG_FORMAT: 'off' }), { enabled: false });
  assert.equal(ServerLogger.resolveHttpLogConfig({ DATABUS_LOG_LEVEL: 'silent' }), { enabled: false });

  const { stderr, sink } = createMockSink();
  const warnLogger = new ServerLogger({ level: 'warn', format: 'text', processLabel: 'test:1', sink });
  const fallback = ServerLogger.resolveHttpLogConfig({ DATABUS_HTTP_LOG_FORMAT: ':method :statu' }, warnLogger);
  assert.equal(fallback, { enabled: true, format: 'dev' });
  assert.is(stderr.length, 1);
  assert.ok(stderr[0].includes(':method :statu'));

  const jsonCfg = ServerLogger.resolveHttpLogConfig({ DATABUS_LOG_FORMAT: 'json' });
  assert.is(jsonCfg.enabled, true);
  assert.is(typeof jsonCfg.format, 'function');

  const fakeTokens = {
    method: () => 'GET',
    url: () => '/health',
    status: () => '200',
    res: () => '12',
    'response-time': () => '0.000',
    'remote-addr': () => '127.0.0.1',
  };
  const accessEntry = JSON.parse(jsonCfg.format(fakeTokens, {}, {}));
  assert.is(accessEntry.status, 200);
  assert.is(accessEntry.responseTimeMs, 0);
});

test('RotatingFileSink persists logs and rotates files when maxSize is exceeded', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'databus-log-test-'));
  try {
    const { sink } = createMockSink();
    const logger = new ServerLogger({
      component: 'persist',
      level: 'info',
      format: 'text',
      processLabel: 'master:1',
      logDir: tmpDir,
      maxFileSize: 120,
      maxFiles: 2,
      sink,
    });

    logger.info('first message that is long enough to trigger rotation soon');
    logger.info('second message that should push over 120 bytes and rotate');
    logger.info('third message in the fresh current log file');

    const currentLog = path.join(tmpDir, 'databus.log');
    const rotatedLog = path.join(tmpDir, 'databus.log.1');
    assert.ok(fs.existsSync(currentLog));
    assert.ok(fs.existsSync(rotatedLog));
    assert.ok(fs.readFileSync(currentLog, 'utf8').includes('third message'));

    const httpCfg = ServerLogger.resolveHttpLogConfig({ DATABUS_LOG_DIR: tmpDir });
    assert.ok(httpCfg.stream);
    assert.is(typeof RotatingFileSink, 'function');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test.run();
