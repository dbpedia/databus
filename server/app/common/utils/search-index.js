const DatabusMessage = require('../databus-message');

/**
 * Asks the master process to update the search index for a resource.
 * The indexing task first drops the resource's document from the index, then re-indexes it
 * from the database, so this is right after a publish (refreshes the document) and after a
 * delete (the resource is gone from the database, so it stays out of the index).
 * Does nothing outside a cluster worker (no master to send to).
 * @param {string} resourceUri
 */
function requestSearchIndexUpdate(resourceUri) {
  if (process.send == undefined) {
    return;
  }

  process.send({
    id: DatabusMessage.REQUEST_SEARCH_INDEX_REBUILD,
    resource: resourceUri
  });
}

module.exports = { requestSearchIndexUpdate };
