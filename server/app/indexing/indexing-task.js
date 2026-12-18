const LookupClient = require('./lookup-client');
const log = require('../common/server-logger').child('indexing');

/** Rebuilds the search document of one resource from the current database content. */
class IndexingTask {

    constructor(resourceURI) {
        this.resourceURI = resourceURI;
    }

    async run() {
        try {
            const report = await LookupClient.reindex(process.env.LOOKUP_BASE_URL, this.resourceURI);
            LookupClient.logReport(`Reindexed <${this.resourceURI}>`, report);
        } catch (err) {
            log.error(`Failed to reindex <${this.resourceURI}>: ${err.message}`);
        }
    }

    equals(task) {
        return task.resourceURI == this.resourceURI;
    }
}

module.exports = IndexingTask;
