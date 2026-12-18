const fs = require('fs');
const path = require('path');

/** The search configuration the Databus sends to Lookup at every start */
const CONFIG_PATH = path.join(__dirname, '../../../search/lookup-config.yml');
const ENDPOINT_PLACEHOLDER = '${SPARQL_ENDPOINT}';

const log = require('../common/server-logger').child('indexing');

function requireBaseUrl(baseUrl) {
  if (!baseUrl) {
    throw new Error('LOOKUP_BASE_URL is not set. It must point to the search service (DBpedia Lookup 1.2.0 or later), e.g. http://lookup:8082');
  }
  return baseUrl.replace(/\/$/, '');
}

/** Reads the response body as JSON if possible, otherwise as text */
async function readBody(response) {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * Talks to the search service (DBpedia Lookup 1.2.0 or later). The Databus owns the whole
 * search configuration: it replaces Lookup's configuration at every start.
 */
class LookupClient {

  /**
   * Replaces Lookup's whole configuration with search/lookup-config.yml, its data source
   * pointing to sparqlEndpoint. The YAML is sent as it is: Lookup parses it.
   * Throws if Lookup is too old or rejects the configuration.
   */
  static async configure(baseUrl, sparqlEndpoint) {
    const url = `${requireBaseUrl(baseUrl)}/api/config`;
    const yaml = fs.readFileSync(CONFIG_PATH, 'utf8').split(ENDPOINT_PLACEHOLDER).join(sparqlEndpoint);

    const response = await fetch(url, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/yaml' },
      body: yaml,
    });
    const body = await readBody(response);

    if (response.status === 404) {
      throw new Error(`The search service at ${baseUrl} has no ${url}. It must be DBpedia Lookup 1.2.0 or later.`);
    }
    if (!response.ok) {
      const errors = body && Array.isArray(body.errors) ? body.errors.join('; ') : JSON.stringify(body);
      throw new Error(`The search service rejected the configuration (${response.status}): ${errors}`);
    }
    for (const warning of (body && body.warnings) || []) {
      log.warn(`Search configuration warning: ${warning}`);
    }
  }

  /** Removes all documents and runs all queries. Returns Lookup's run report. */
  static async rebuild(baseUrl) {
    return LookupClient.post(baseUrl, '/api/index/rebuild', '');
  }

  /** Rebuilds the document of one resource from all fields; removes it if nothing is returned. */
  static async reindex(baseUrl, resourceUri) {
    return LookupClient.post(baseUrl, '/api/index/run', new URLSearchParams({ values: resourceUri }).toString());
  }

  static async post(baseUrl, route, form) {
    const response = await fetch(`${requireBaseUrl(baseUrl)}${route}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form,
    });
    const body = await readBody(response);
    if (!response.ok) {
      throw new Error(`${route} failed (${response.status}): ${typeof body === 'string' ? body : JSON.stringify(body)}`);
    }
    return body;
  }

  /** Logs a run report: overall status and every failed query */
  static logReport(label, report) {
    if (!report || typeof report !== 'object') {
      log.info(`${label}: done`);
      return;
    }
    const docs = report.documents || {};
    log.info(`${label}: ${report.status} (${docs.written ?? 0} written, ${docs.deleted ?? 0} deleted)`);
    for (const field of report.fields || []) {
      for (const query of field.queries || []) {
        if (query.error) {
          log.warn(`  ${field.name}[${query.query}] failed: ${query.error}`);
        }
      }
    }
    for (const warning of report.warnings || []) {
      log.warn(`  warning: ${warning}`);
    }
  }
}

module.exports = LookupClient;
