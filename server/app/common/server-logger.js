const cluster = require('cluster');
const fs = require('fs');
const path = require('path');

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

const ALLOWED_HTTP_FORMATS = new Set(['dev', 'combined', 'common', 'short', 'tiny']);
const DEFAULT_MAX_LOG_SIZE = 10 * 1024 * 1024; // 10 MiB
const DEFAULT_MAX_LOG_FILES = 5;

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

/**
 * Converts a value into a JSON-safe structure, replacing only true ancestor cycles
 * with "[Circular]" while allowing shared non-cyclic references to serialize in full.
 */
function toJsonSafe(value, ancestors = new Set()) {
  if (value instanceof Error) {
    return { name: value.name, message: value.message, stack: value.stack };
  }
  if (typeof value === 'bigint') {
    return value.toString();
  }
  if (typeof value !== 'object' || value === null) {
    return value;
  }
  if (ancestors.has(value)) {
    return '[Circular]';
  }

  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) => toJsonSafe(item, ancestors));
    }
    const result = {};
    for (const [key, val] of Object.entries(value)) {
      if (val !== undefined && typeof val !== 'function' && typeof val !== 'symbol') {
        result[key] = toJsonSafe(val, ancestors);
      }
    }
    return result;
  } finally {
    ancestors.delete(value);
  }
}

function safeJsonStringify(value) {
  return JSON.stringify(toJsonSafe(value));
}

function serializeMeta(meta) {
  if (meta === undefined) return undefined;
  return toJsonSafe(meta);
}

function defaultProcessLabel() {
  return cluster.isPrimary ? `master:${process.pid}` : `worker:${process.pid}`;
}

/**
 * Appends log lines to a file with size-based rotation (<file>.1 .. <file>.N).
 */
class RotatingFileSink {
  constructor(filePath, maxSize = DEFAULT_MAX_LOG_SIZE, maxFiles = DEFAULT_MAX_LOG_FILES) {
    this.filePath = filePath;
    this.maxSize = Number.isFinite(maxSize) && maxSize > 0 ? maxSize : DEFAULT_MAX_LOG_SIZE;
    this.maxFiles = Number.isFinite(maxFiles) && maxFiles >= 1 ? maxFiles : DEFAULT_MAX_LOG_FILES;
    this._dirReady = false;
  }

  _ensureDir() {
    if (this._dirReady) return;
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    this._dirReady = true;
  }

  _rotateIfNeeded(nextBytes) {
    if (!fs.existsSync(this.filePath)) return;
    const { size } = fs.statSync(this.filePath);
    if (size + nextBytes <= this.maxSize) return;

    for (let i = this.maxFiles; i >= 1; i--) {
      const src = i === 1 ? this.filePath : `${this.filePath}.${i - 1}`;
      const dst = `${this.filePath}.${i}`;
      if (fs.existsSync(src)) {
        if (i === this.maxFiles && fs.existsSync(dst)) {
          fs.unlinkSync(dst);
        }
        fs.renameSync(src, dst);
      }
    }
  }

  writeLine(line) {
    try {
      this._ensureDir();
      const payload = line.endsWith('\n') ? line : `${line}\n`;
      this._rotateIfNeeded(Buffer.byteLength(payload, 'utf8'));
      fs.appendFileSync(this.filePath, payload, 'utf8');
    } catch {
      // Never crash the server if log disk persistence fails
    }
  }
}

/**
 * Structured, level-filtered server logger with zero external dependencies.
 * Reads DATABUS_LOG_LEVEL (error|warn|info|debug|silent, default: info),
 * DATABUS_LOG_FORMAT (text|json, default: text), and optional DATABUS_LOG_DIR.
 */
class ServerLogger {

  /**
   * @param {object} [options]
   * @param {string} [options.component] Component/module name included in log entries
   * @param {string} [options.level] Explicit log level override
   * @param {string} [options.format] Explicit log format override ('text'|'json')
   * @param {string} [options.processLabel] Explicit process label override
   * @param {string} [options.logDir] Explicit directory for persistent rotating log files
   * @param {number} [options.maxFileSize] Max bytes per log file before rotation
   * @param {number} [options.maxFiles] Max rotated backup files to retain
   * @param {object} [options.sink] Output sink with log(line) and error(line)
   */
  constructor(options = {}) {
    this.component = options.component || null;
    this._explicitLevel = options.level;
    this._explicitFormat = options.format;
    this._processLabel = options.processLabel || null;
    this._explicitLogDir = options.logDir;
    this._maxFileSize = options.maxFileSize;
    this._maxFiles = options.maxFiles;
    this._sink = options.sink || console;
    this._fileSink = options._fileSink || null;
    this._fileSinkDir = null;
  }

  get level() {
    return normalizeLevel(this._explicitLevel ?? process.env.DATABUS_LOG_LEVEL);
  }

  get format() {
    return normalizeFormat(this._explicitFormat ?? process.env.DATABUS_LOG_FORMAT);
  }

  _getFileSink() {
    if (this._fileSink) return this._fileSink;
    const logDir = this._explicitLogDir ?? process.env.DATABUS_LOG_DIR;
    if (!logDir || typeof logDir !== 'string' || !logDir.trim()) return null;

    const trimmedDir = logDir.trim();
    if (this._fileSinkDir !== trimmedDir) {
      const maxSize = Number(this._maxFileSize ?? process.env.DATABUS_LOG_MAX_SIZE);
      const maxFiles = Number(this._maxFiles ?? process.env.DATABUS_LOG_MAX_FILES);
      this._fileSink = new RotatingFileSink(
        path.join(trimmedDir, 'databus.log'),
        Number.isFinite(maxSize) && maxSize > 0 ? maxSize : DEFAULT_MAX_LOG_SIZE,
        Number.isFinite(maxFiles) && maxFiles >= 1 ? maxFiles : DEFAULT_MAX_LOG_FILES
      );
      this._fileSinkDir = trimmedDir;
    }
    return this._fileSink;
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
      logDir: this._explicitLogDir,
      maxFileSize: this._maxFileSize,
      maxFiles: this._maxFiles,
      sink: this._sink,
      _fileSink: this._fileSink,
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

    const fileSink = this._getFileSink();
    if (fileSink) {
      fileSink.writeLine(formatted);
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
   * DATABUS_LOG_FORMAT=json, and optional DATABUS_ACCESS_LOG_FILE / DATABUS_LOG_DIR.
   * @param {object} [env]
   * @param {ServerLogger} [warnLogger]
   * @returns {{ enabled: boolean, format?: string | Function, stream?: object }}
   */
  static resolveHttpLogConfig(env = process.env, warnLogger = rootLogger) {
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

    const accessLogPath = (typeof env.DATABUS_ACCESS_LOG_FILE === 'string' && env.DATABUS_ACCESS_LOG_FILE.trim())
      ? env.DATABUS_ACCESS_LOG_FILE.trim()
      : ((typeof env.DATABUS_LOG_DIR === 'string' && env.DATABUS_LOG_DIR.trim())
        ? path.join(env.DATABUS_LOG_DIR.trim(), 'access.log')
        : null);

    let stream;
    if (accessLogPath) {
      const maxSize = Number(env.DATABUS_LOG_MAX_SIZE);
      const maxFiles = Number(env.DATABUS_LOG_MAX_FILES);
      const fileSink = new RotatingFileSink(
        accessLogPath,
        Number.isFinite(maxSize) && maxSize > 0 ? maxSize : DEFAULT_MAX_LOG_SIZE,
        Number.isFinite(maxFiles) && maxFiles >= 1 ? maxFiles : DEFAULT_MAX_LOG_FILES
      );
      stream = {
        write(message) {
          process.stdout.write(message);
          fileSink.writeLine(message);
        },
      };
    }

    const useJson = lowered === 'json' || (!rawHttpFormat && normalizeFormat(env.DATABUS_LOG_FORMAT) === 'json');
    if (useJson) {
      const jsonFormatter = (tokens, req, res) => {
        const status = Number(tokens.status(req, res));
        const responseTime = Number(tokens['response-time'](req, res));
        return safeJsonStringify({
          timestamp: new Date().toISOString(),
          level: 'info',
          process: defaultProcessLabel(),
          pid: process.pid,
          component: 'http',
          method: tokens.method(req, res),
          url: tokens.url(req, res),
          status: Number.isFinite(status) ? status : null,
          contentLength: tokens.res(req, res, 'content-length') || null,
          responseTimeMs: Number.isFinite(responseTime) ? responseTime : null,
          remoteAddr: tokens['remote-addr'](req, res) || null,
        });
      };
      return stream ? { enabled: true, format: jsonFormatter, stream } : { enabled: true, format: jsonFormatter };
    }

    let format = 'dev';
    if (lowered) {
      if (ALLOWED_HTTP_FORMATS.has(lowered)) {
        format = lowered;
      } else {
        warnLogger.warn(`Unsupported DATABUS_HTTP_LOG_FORMAT "${rawHttpFormat}"; falling back to "dev"`);
      }
    }

    return stream ? { enabled: true, format, stream } : { enabled: true, format };
  }
}

const rootLogger = new ServerLogger();

module.exports = rootLogger;
module.exports.ServerLogger = ServerLogger;
module.exports.RotatingFileSink = RotatingFileSink;
module.exports.LEVELS = LEVELS;
module.exports.ALLOWED_HTTP_FORMATS = ALLOWED_HTTP_FORMATS;
module.exports.normalizeLevel = normalizeLevel;
module.exports.normalizeFormat = normalizeFormat;
