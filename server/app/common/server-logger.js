const cluster = require('cluster');

const LEVELS = {
  silent: -1,
  error: 0,
  warn: 1,
  info: 2,
  debug: 3,
};

const LEVEL_ALIASES = {
  off: 'silent',
  none: 'silent',
  warning: 'warn',
};

/**
 * Normalizes a log level string into a supported level name.
 * @param {string} [raw]
 * @returns {'silent'|'error'|'warn'|'info'|'debug'}
 */
function normalizeLevel(raw) {
  if (typeof raw !== 'string') return 'info';
  const normalized = raw.trim().toLowerCase();
  const mapped = LEVEL_ALIASES[normalized] || normalized;
  return Object.prototype.hasOwnProperty.call(LEVELS, mapped) ? mapped : 'info';
}

/**
 * Normalizes a log format string into 'text' or 'json'.
 * @param {string} [raw]
 * @returns {'text'|'json'}
 */
function normalizeFormat(raw) {
  if (typeof raw !== 'string') return 'text';
  return raw.trim().toLowerCase() === 'json' ? 'json' : 'text';
}

function safeJsonStringify(value) {
  const seen = new WeakSet();
  return JSON.stringify(value, (_key, val) => {
    if (val instanceof Error) {
      return { name: val.name, message: val.message, stack: val.stack };
    }
    if (typeof val === 'object' && val !== null) {
      if (seen.has(val)) return '[Circular]';
      seen.add(val);
    }
    return val;
  });
}

function serializeMeta(meta) {
  if (meta === undefined) return undefined;
  if (meta instanceof Error) {
    return { name: meta.name, message: meta.message, stack: meta.stack };
  }
  return meta;
}

function defaultProcessLabel() {
  return cluster.isPrimary ? `master:${process.pid}` : `worker:${process.pid}`;
}

/**
 * Structured, level-filtered server logger with zero external dependencies.
 * Reads DATABUS_LOG_LEVEL (error|warn|info|debug|silent, default: info)
 * and DATABUS_LOG_FORMAT (text|json, default: text) when no explicit options are passed.
 */
class ServerLogger {

  /**
   * @param {object} [options]
   * @param {string} [options.component] Component/module name included in log entries
   * @param {string} [options.level] Explicit log level override
   * @param {string} [options.format] Explicit log format override ('text'|'json')
   * @param {string} [options.processLabel] Explicit process label override
   * @param {object} [options.sink] Output sink with log(line) and error(line)
   */
  constructor(options = {}) {
    this.component = options.component || null;
    this._explicitLevel = options.level;
    this._explicitFormat = options.format;
    this._processLabel = options.processLabel || null;
    this._sink = options.sink || console;
  }

  get level() {
    return normalizeLevel(this._explicitLevel ?? process.env.DATABUS_LOG_LEVEL);
  }

  get format() {
    return normalizeFormat(this._explicitFormat ?? process.env.DATABUS_LOG_FORMAT);
  }

  /**
   * Returns true if messages at the given level should be emitted.
   * @param {string} level
   * @returns {boolean}
   */
  isLevelEnabled(level) {
    const target = LEVELS[normalizeLevel(level)];
    const current = LEVELS[this.level];
    return target <= current && current > LEVELS.silent;
  }

  /**
   * Creates a child logger scoped to a component name, inheriting configuration and sink.
   * @param {string} component
   * @returns {ServerLogger}
   */
  child(component) {
    return new ServerLogger({
      component,
      level: this._explicitLevel,
      format: this._explicitFormat,
      processLabel: this._processLabel,
      sink: this._sink,
    });
  }

  /**
   * Formats a log entry as a single text or JSON line.
   * @param {string} level
   * @param {*} message
   * @param {*} [meta]
   * @returns {string}
   */
  formatEntry(level, message, meta) {
    const timestamp = new Date().toISOString();
    const processLabel = this._processLabel || defaultProcessLabel();
    const msgText = message instanceof Error
      ? message.message
      : (typeof message === 'string' ? message : safeJsonStringify(message));

    const effectiveMeta = meta !== undefined
      ? meta
      : (message instanceof Error ? message : undefined);

    if (this.format === 'json') {
      const payload = {
        timestamp,
        level,
        process: processLabel,
        pid: process.pid,
      };
      if (this.component) payload.component = this.component;
      payload.message = msgText;
      if (effectiveMeta !== undefined) {
        payload.meta = serializeMeta(effectiveMeta);
      }
      return safeJsonStringify(payload);
    }

    const prefix = this.component
      ? `${timestamp} [${level.toUpperCase()}] [${processLabel}] [${this.component}]`
      : `${timestamp} [${level.toUpperCase()}] [${processLabel}]`;

    let line = `${prefix} ${msgText}`;
    if (effectiveMeta instanceof Error) {
      if (effectiveMeta.stack) {
        line += `\n${effectiveMeta.stack}`;
      }
    } else if (effectiveMeta !== undefined) {
      line += ` ${typeof effectiveMeta === 'string' ? effectiveMeta : safeJsonStringify(effectiveMeta)}`;
    }
    return line;
  }

  log(level, message, meta) {
    const normalized = normalizeLevel(level);
    if (normalized === 'silent' || !this.isLevelEnabled(normalized)) {
      return;
    }
    const formatted = this.formatEntry(normalized, message, meta);
    if (normalized === 'error' || normalized === 'warn') {
      this._sink.error(formatted);
    } else {
      this._sink.log(formatted);
    }
  }

  error(message, meta) {
    this.log('error', message, meta);
  }

  warn(message, meta) {
    this.log('warn', message, meta);
  }

  info(message, meta) {
    this.log('info', message, meta);
  }

  debug(message, meta) {
    this.log('debug', message, meta);
  }

  /**
   * Resolves morgan HTTP request logging configuration from environment variables.
   * Honors DATABUS_LOG_LEVEL=silent, DATABUS_HTTP_LOG_FORMAT (dev|combined|common|short|tiny|json|off),
   * and DATABUS_LOG_FORMAT=json.
   * @param {object} [env]
   * @returns {{ enabled: boolean, format?: string | Function }}
   */
  static resolveHttpLogConfig(env = process.env) {
    if (normalizeLevel(env.DATABUS_LOG_LEVEL) === 'silent') {
      return { enabled: false };
    }

    const rawHttpFormat = typeof env.DATABUS_HTTP_LOG_FORMAT === 'string'
      ? env.DATABUS_HTTP_LOG_FORMAT.trim()
      : '';

    const lowered = rawHttpFormat.toLowerCase();
    if (lowered === 'off' || lowered === 'none' || lowered === 'false') {
      return { enabled: false };
    }

    const useJson = lowered === 'json' || (!rawHttpFormat && normalizeFormat(env.DATABUS_LOG_FORMAT) === 'json');
    if (useJson) {
      const jsonFormatter = (tokens, req, res) => safeJsonStringify({
        timestamp: new Date().toISOString(),
        level: 'info',
        process: defaultProcessLabel(),
        pid: process.pid,
        component: 'http',
        method: tokens.method(req, res),
        url: tokens.url(req, res),
        status: Number(tokens.status(req, res)) || null,
        contentLength: tokens.res(req, res, 'content-length') || null,
        responseTimeMs: Number(tokens['response-time'](req, res)) || null,
        remoteAddr: tokens['remote-addr'](req, res) || null,
      });
      return { enabled: true, format: jsonFormatter };
    }

    return { enabled: true, format: rawHttpFormat || 'dev' };
  }
}

const rootLogger = new ServerLogger();

module.exports = rootLogger;
module.exports.ServerLogger = ServerLogger;
module.exports.LEVELS = LEVELS;
module.exports.normalizeLevel = normalizeLevel;
module.exports.normalizeFormat = normalizeFormat;
