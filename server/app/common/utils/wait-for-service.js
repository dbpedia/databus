const log = require('../server-logger').child('startup');

async function waitForService(url, maxAttempts = 30, delayMs = 1000) {
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const response = await fetch(url, { method: 'HEAD' });
      if (response.ok || response.status === 404 || response.status === 405) {
        log.info(`Service is online at ${url} (attempt ${attempt})`);
        return true;
      }
    } catch (_) {
    }

    log.debug(`Attempt ${attempt}/${maxAttempts} failed for ${url}. Retrying in ${delayMs}ms...`);
    await delay(delayMs);
  }

  log.error(`Service at ${url} did not come online after ${maxAttempts} attempts.`);
  return false;
}

async function waitForLookup(baseUrl, maxAttempts = 30, delayMs = 1000) {
  const url = `${baseUrl.replace(/\/$/, '')}/api/search?query=health`;
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const response = await fetch(url);
      if (response.ok) {
        log.info(`Lookup is online at ${baseUrl} (attempt ${attempt})`);
        return true;
      }
    } catch (_) {
    }

    log.debug(`Attempt ${attempt}/${maxAttempts} failed for lookup ${baseUrl}. Retrying in ${delayMs}ms...`);
    await delay(delayMs);
  }

  log.error(`Lookup at ${baseUrl} did not come online after ${maxAttempts} attempts.`);
  return false;
}

/**
 * Pings a SPARQL endpoint (e.g. Virtuoso directly or via GStore /sparql) with a
 * lightweight ASK query to verify database availability on startup.
 */
async function waitForSparql(sparqlUrl, maxAttempts = 30, delayMs = 1000) {
  const url = `${sparqlUrl.replace(/\/$/, '')}?query=${encodeURIComponent('ASK { ?s ?p ?o }')}`;
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const response = await fetch(url, {
        method: 'GET',
        headers: { Accept: 'application/sparql-results+json' },
      });
      if (response.ok) {
        log.info(`SPARQL endpoint is online at ${sparqlUrl} (attempt ${attempt})`);
        return true;
      }
    } catch (_) {
    }

    log.debug(`Attempt ${attempt}/${maxAttempts} failed for SPARQL endpoint ${sparqlUrl}. Retrying in ${delayMs}ms...`);
    await delay(delayMs);
  }

  log.error(`SPARQL endpoint at ${sparqlUrl} did not come online after ${maxAttempts} attempts.`);
  return false;
}

module.exports = waitForService;
module.exports.waitForLookup = waitForLookup;
module.exports.waitForSparql = waitForSparql;
