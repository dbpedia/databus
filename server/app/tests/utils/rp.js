/**
 * The part of request-promise's API the tests use, on Node's built-in fetch.
 * Replaces the deprecated request/request-promise packages.
 *
 * Takes a URL string or options: method (GET), uri | url, headers, body, json, form,
 *          resolveWithFullResponse (false), simple (true), followRedirect (true)
 * - json: true sends an object body as JSON, asks for JSON and parses the answer
 *   (falls back to the raw text if it is not JSON); an object is sent as the JSON body
 * - form: an object sent as application/x-www-form-urlencoded
 * - simple: true rejects non-2xx answers with a StatusCodeError
 * - Like request, redirects are only followed for GET and HEAD
 *
 * Resolves to the body, or to { statusCode, headers, body } with resolveWithFullResponse.
 */

class StatusCodeError extends Error {
  constructor(response) {
    super(`${response.statusCode} - ${typeof response.body === 'string' ? response.body : JSON.stringify(response.body)}`);
    this.name = 'StatusCodeError';
    this.statusCode = response.statusCode;
    this.error = response.body;
    this.response = response;
  }
}

async function rp(options) {
  if (typeof options === 'string') {
    options = { uri: options };
  }
  const method = (options.method || 'GET').toUpperCase();
  const url = options.uri || options.url;
  const headers = { ...(options.headers || {}) };
  const hasHeader = (name) => Object.keys(headers).some((h) => h.toLowerCase() === name);
  const json = options.json !== undefined && options.json !== false;

  let body = options.body;
  if (options.json !== undefined && typeof options.json === 'object') {
    body = options.json;
  }
  if (options.form) {
    body = new URLSearchParams(options.form).toString();
    if (!hasHeader('content-type')) headers['content-type'] = 'application/x-www-form-urlencoded';
  } else if (json && body !== undefined && typeof body !== 'string') {
    body = JSON.stringify(body);
    if (!hasHeader('content-type')) headers['content-type'] = 'application/json';
  }
  if (json && !hasHeader('accept')) headers['accept'] = 'application/json';

  const follow = options.followRedirect !== false && (method === 'GET' || method === 'HEAD');
  const res = await fetch(url, { method, headers, body, redirect: follow ? 'follow' : 'manual' });

  let responseBody = await res.text();
  if (json && responseBody !== '') {
    try {
      responseBody = JSON.parse(responseBody);
    } catch (_) {
      // not JSON: keep the text, like request-promise
    }
  }

  const response = {
    statusCode: res.status,
    headers: Object.fromEntries(res.headers.entries()),
    body: responseBody,
  };

  if (options.simple !== false && (res.status < 200 || res.status >= 300)) {
    throw new StatusCodeError(response);
  }

  return options.resolveWithFullResponse ? response : responseBody;
}

module.exports = rp;
module.exports.StatusCodeError = StatusCodeError;
