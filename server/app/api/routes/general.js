var http = require('http');
const axios = require('axios');
const jsonld = require('jsonld');
var cors = require('cors');
const JsonldUtils = require('../../../../public/js/utils/jsonld-utils');
const DatabusUris = require('../../../../public/js/utils/databus-uris');
const DatabusLogger = require('../../common/databus-logger');
const GroupWriter = require('../lib/group-writer');
const ArtifactWriter = require('../lib/artifact-writer');
const CollectionWriter = require('../lib/collection-writer');
const VersionWriter = require('../lib/version-writer');
const ApiError = require('../../common/utils/api-error');
var SparqlParser = require('sparqljs').Parser;

const ALLOWED_QUERY_TYPES = [
  "SELECT", "ASK", "DESCRIBE", "CONSTRUCT"
]

const MSG_SPARQL_UPDATES_DISABLED = "FORBIDDEN: SPARQL updates are disabled. Please use the API for write operations.";

/**
 * Validates a SPARQL query string. Returns null when allowed, or { status, message }
 * when rejected (403 for non-read operations, 400 for unparseable queries — fail closed).
 */
function validateSparqlQuery(query) {
  if (typeof query !== 'string' || query.trim() === '') {
    return { status: 400, message: 'Missing or invalid SPARQL query.' };
  }

  try {
    var parser = new SparqlParser({ skipValidation: true });
    var parsedQuery = parser.parse(query);
    if (!ALLOWED_QUERY_TYPES.includes(parsedQuery.queryType)) {
      return { status: 403, message: MSG_SPARQL_UPDATES_DISABLED };
    }
    return null;
  } catch (err) {
    return { status: 400, message: `Invalid SPARQL query: ${err.message}` };
  }
}

const MSG_NO_GRAPH_FOUND = `No processable graphs found in the input. Your input has to contain at least one graph of either type databus:Group, databus:Artifact or databus:Version.`

/**
 * Streams the answer of the SPARQL endpoint to the client with its status and content type.
 * Errors of the endpoint itself (4xx/5xx) are passed through as they are.
 */
async function proxySparql(res, config) {
  try {
    const response = await axios({ ...config, responseType: 'stream', validateStatus: () => true });
    res.status(response.status);
    if (response.headers['content-type']) {
      res.set('Content-Type', response.headers['content-type']);
    }
    response.data.pipe(res);
  } catch (err) {
    res.status(502).send(`SPARQL endpoint unavailable: ${err.message}`);
  }
}

module.exports = function (router, protector, webdav) {

  router.get('/sparql', cors(), function (req, res, next) {

    const forwardedPath = req.originalUrl.replace('/system', '');
    const params = new URL(forwardedPath, 'http://localhost').searchParams;

    if (params.has('update')) {
      res.status(403).send(MSG_SPARQL_UPDATES_DISABLED);
      return;
    }

    const queries = params.getAll('query');
    if (queries.length === 0 || queries.every((q) => q === '')) {
      next('route');
      return;
    }

    for (const q of queries) {
      const error = validateSparqlQuery(q);
      if (error) {
        res.status(error.status).send(error.message);
        return;
      }
    }

    var url = `${process.env.DATABUS_DATABASE_URL}${forwardedPath}`;
    proxySparql(res, { method: 'GET', url: url });
  });

  router.post('/sparql', cors(), async function (req, res) {


    var query = req.body.query;

    var sparqlEndpoint = `${process.env.DATABUS_DATABASE_URL}/sparql`;
    var accept = req.headers['accept']

    const error = validateSparqlQuery(query);
    if (error) {
      res.status(error.status).send(error.message);
      return;
    }
    

    if (accept == undefined) {
      accept = 'application/json';
    }

    proxySparql(res, {
      method: 'POST',
      url: sparqlEndpoint,
      data: "query=" + encodeURIComponent(query),
      headers: {
        "Accept": accept,
        "Content-type": "application/x-www-form-urlencoded"
      },
    });
  });

  router.post('/api/register', protector.protect(true), registerData);
  router.post('/api/publish', protector.protect(true), registerData);

  /**
   * Tries to create a new user in the user database
   * @param {subect of the logged in user} sub 
   * @param {account name of the logged in user} accountName 
   * @returns 
   */
  async function createUser(sub, accountName) {

    var accountExists = await protector.hasUser(accountName);
    console.log(`Account does not exist yet!`);

    if(accountExists) {
      throw new ApiError(401, accountName, `Account <${accountName}> already exists.`, null);
    }

    try {
      
      console.log(`Adding to user database...`);
      await protector.addUser(sub, accountName, accountName);

      return {
        sub: sub,
        accountName: accountName
      };
    } catch(err) {
      console.log(err);
      throw new ApiError(500, accountName, `Failed to write to user database`, null);
    }
  }


  async function registerData(req, res, next) {

    try {

      var userData = {
        sub: req.databus.sub,
        accounts: req.databus.accounts
      };

      var verifyParts = null;
      
      if(req.query['fetch-file-properties'] == "false") {
        verifyParts = false;
      }

      if(req.query['fetch-file-properties'] == "true") {
        verifyParts = true;
      }

      var logger = new DatabusLogger(req.query['log-level']);
      var processedResources = 0;
      var expandedGraphs = await jsonld.flatten(req.body);
     
      try {
        // Publish collections
        var collectionGraphs = JsonldUtils.getTypedGraphs(expandedGraphs, DatabusUris.DATABUS_COLLECTION);
        logger.debug(null, `Found ${collectionGraphs.length} collection graphs.`, null);

        for (var collectionGraph of collectionGraphs) {
          processedResources++;
          var collectionWriter = new CollectionWriter(logger);
          await collectionWriter.writeResource(req, userData, expandedGraphs, collectionGraph[DatabusUris.JSONLD_ID]);
        }

        // Publish groups
        var groupGraphs = JsonldUtils.getTypedGraphs(expandedGraphs, DatabusUris.DATABUS_GROUP);
        logger.debug(null, `Found ${groupGraphs.length} group graphs.`, null);

        for (var collectionGraph of groupGraphs) {
          processedResources++;
          var groupWriter = new GroupWriter(logger);
          await groupWriter.writeResource(req, userData, expandedGraphs, collectionGraph[DatabusUris.JSONLD_ID]);
        }

        // Publish artifacts
        var artifactGraphs = JsonldUtils.getTypedGraphs(expandedGraphs, DatabusUris.DATABUS_ARTIFACT);
        logger.debug(null, `Found ${artifactGraphs.length} artifact graphs.`, null);

        for (var artifactGraph of artifactGraphs) {
          processedResources++;

          var artifactWriter = new ArtifactWriter(logger);
          await artifactWriter.writeResource(req, userData, expandedGraphs, artifactGraph[DatabusUris.JSONLD_ID]);
        }

        // Publish versions
        var datasetGraphs = JsonldUtils.getTypedGraphs(expandedGraphs, DatabusUris.DATABUS_VERSION);
        logger.debug(null, `Found ${datasetGraphs.length} version graphs.`, null);

        for (var datasetGraph of datasetGraphs) {
          processedResources++;
          var versionWriter = new VersionWriter(logger, verifyParts);
          await versionWriter.writeResource(req, userData, expandedGraphs, datasetGraph[DatabusUris.JSONLD_ID]);
        }

        
      }
      catch(apiError) {
        logger.error(apiError.resource, apiError.message, apiError.body);
        res.status(apiError.statusCode).json(logger.getReport());
        return;
      }

      if(processedResources == 0) {
        logger.error(null, MSG_NO_GRAPH_FOUND, req.body);
        res.status(400).json(logger.getReport());
        return;
      }

      res.status(200).json(logger.getReport());

    } catch (err) {
      console.log(err);
      res.status(500).send(err);
    } 
  }

  router.get('/api/search', cors(), function (req, res, next) {

    var queryString = '';
    var first = true;

    for (var param in req.query) {
      queryString += `${first ? '?' : '&'}${param}=${req.query[param]}`;
      first = false;
    }

    var search = `${process.env.LOOKUP_BASE_URL}/api/search${queryString}`;

    http.get(search, function (response) {
      response.setEncoding('utf8');

      var resBody = '';

      response.on('data', function (chunk) {
        resBody += chunk
      });

      response.on('end', function () {

        try {
          var resBodyJson = JSON.parse(resBody);
          resBodyJson.query = req.query.query;
          res.status(200).send(resBodyJson);
        } catch (err) {
          console.log(err);
          res.status(404).send('Search Unavailable.');
        }
      });
    }).on("error", function (err) {
      console.log(err);
      res.status(404).send('Search Unavailable.');
    });
  });
}