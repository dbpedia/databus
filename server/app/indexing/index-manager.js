const IndexingTask = require('./indexing-task');
const LookupClient = require('./lookup-client');
const { waitForLookup } = require('../common/utils/wait-for-service.js');
const log = require('../common/server-logger').child('indexing');

/**
 * Keeps the search index in step with the database. At startup it configures the search
 * service and rebuilds the index; afterwards it reindexes changed resources one at a time.
 */
class IndexManager {

    constructor(tickRate) {
        this.tasks = [];
        this.tickRate = tickRate;
        this.isRunningTask = false;
    }

    /** Configures the search service and rebuilds the index. Throws if search cannot be set up. */
    async start() {
        await this.configure();
        await this.buildIndex();
        this.iid = setInterval(this.tick.bind(this), this.tickRate);
    }

    async configure() {
        const baseUrl = process.env.LOOKUP_BASE_URL;
        if (!baseUrl) {
            throw new Error('LOOKUP_BASE_URL is not set. It must point to the search service (DBpedia Lookup 1.2.0 or later), e.g. http://lookup:8082');
        }

        log.info(`Waiting for the search service at ${baseUrl}...`);
        if (!await waitForLookup(baseUrl, 30, 1000)) {
            throw new Error(`The search service is not reachable at ${baseUrl}.`);
        }

        const endpoint = `${process.env.DATABUS_DATABASE_URL}/sparql`;
        await LookupClient.configure(baseUrl, endpoint);
        log.info(`Search service configured, data source ${endpoint}.`);
    }

    /**
     * Rebuilds the whole search index. Runs before the workers start serving, so nobody
     * sees the index while it is empty. Failed queries are logged, the start goes on.
     */
    async buildIndex() {
        try {
            const report = await LookupClient.rebuild(process.env.LOOKUP_BASE_URL);
            LookupClient.logReport('Search index rebuilt', report);
        } catch (err) {
            log.error(`Failed to rebuild the search index: ${err.message}`);
        }
    }

    async runNextTask() {
        this.isRunningTask = true;
        var task = this.tasks.shift();
        await task.run();
        this.isRunningTask = false;
    }

    tick() {
        if(this.isRunningTask) {
            return;
        }

        if(this.tasks.length == 0) {
            return;
        }

        this.runNextTask();
    }

    /** Queues a reindex of the resource; a resource already queued is not queued twice. */
    updateResource(resourceURI) {

        if(resourceURI == null) {
            return;
        }

        let indexingTask = new IndexingTask(resourceURI);

        for(var existingTask of this.tasks) {
            if(existingTask.equals(indexingTask)) {
                return;
            }
        }

        this.tasks.push(indexingTask);
    }
}

module.exports = IndexManager;
