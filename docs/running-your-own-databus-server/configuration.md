# Server Configuration

## Mandatory Configuration

Configure your Databus installation by changing the values in the `.env` file in the root directory of the repository. The following values can be configured:

* **DATABUS\_RESOURCE\_BASE\_URL**: The base resource URL. All Databus resources will start with this URL prefix. Make sure that it matches the DNS entry pointing to your Databus server so that HTTP requests on the resource identifiers will point to your Databus deployment.
* **DATABUS\_OIDC\_ISSUER\_BASE\_URL**: Base URL of your OIDC provider
* **DATABUS\_OIDC\_CLIENT\_ID**: Client Id of your OIDC client
* **DATABUS\_OIDC\_SECRET**: Client Secret of your OIDC client
* **VIRTUOSO\_PASSWORD**: The password of the VIRTUOSO\_USER account

If you would like to use the internal reverse proxy with automatic HTTPS (certificate) provisioning follow further [proxy configuration instructions](https-and-proxy-setup.md). Otherwise it is required to configure an external reverse proxy with a TLS-encrypted connection (HTTPS) of your choice for the Databus container (port 3000 by default - see [example config](https-and-proxy-setup.md#external-proxy-example)).

## Advanced Configuration

The configuration can be adjusted by modifying the `docker-compose.yml` file directly. The compose file starts 4 docker containers.

### Databus Container

The Databus container holds the Databus server application (port 3000). The internal port can be mapped to an outside port using the docker-compose port settings. Search requests at `/api/search` are passed on to the [Lookup container](#lookup-container).

The Databus container accepts the following environment variables:

* **DATABUS\_RESOURCE\_BASE\_URL**: The base resource URL. All Databus resources will start with this URL prefix. Make sure that it matches the DNS entry pointing to your Databus server so that HTTP requests on the resource identifiers will point to your Databus deployment.
* **DATABUS\_DATABASE\_URL**: The URL of your GStore database. Can be left as is. Change this only if you want to host your database elsewhere and you know what you are doing.
* **DATABUS\_OIDC\_ISSUER\_BASE\_URL**: Base URL of your OIDC provider
* **DATABUS\_OIDC\_CLIENT\_ID**: Client Id of your OIDC client
* **DATABUS\_OIDC\_SECRET**: Client Secret of your OIDC client
* **DATABUS\_PRIVATE\_MODE**: Default is *false*. If set to *true* this will return an HTTP status code of **401** when trying to access the Databus without authentication.
    * When set to *true*, the Databus will only allow access to users that have the required OIDC role. Therefore you need to configure additionally:
    * **DATABUS\_OIDC\_REQUIRED\_ROLE**: The required role of your OIDC provider that is needed to access the Databus. The role needs to be configured in your OIDC provider and assigned to the users that should have access to the Databus
	* **DATABUS\_OIDC\_RESPONSE\_TYPE=code**: The response type of the OIDC provider. Default is *code*. Change this only if you know what you are doing.
* **METRICS\_PORT**: If set, starts the Prometheus endpoint on this port at `/metrics`. Downloads are counted either way. See [Download Metrics](download-metrics.md).
* **METRICS\_FLUSH\_INTERVAL**: Seconds between writes of the download counts to the triple store. Default is *30*.
* **LOOKUP\_BASE\_URL**: Required. The URL of the search service, `http://lookup:8082` in the provided compose files. It must be [DBpedia Lookup](https://github.com/dbpedia/dbpedia-lookup) 1.2.0 or later. Without it, or if the search service does not accept the configuration, the Databus does not start and logs why.
* **LOOKUP\_SPARQL\_ENDPOINT**: The SPARQL endpoint the search service reads the index data from. Default is `${DATABUS_DATABASE_URL}/sparql`. Set it when the search service cannot reach the database under that URL, for example when the Databus runs on the host and Lookup in a container (`http://gstore:8080/sparql`).
* **DATABUS\_LOG\_LEVEL**: Controls server log verbosity. Supported values: `error`, `warn`, `info` (default), `debug`, `silent`.
* **DATABUS\_LOG\_FORMAT**: Controls server log output format. Supported values: `text` (default) and `json` (structured single-line JSON).
* **DATABUS\_HTTP\_LOG\_FORMAT**: Controls HTTP access log format (`dev`, `combined`, `common`, `short`, `tiny`, `json`, or `off` to disable). Defaults to `dev` (or `json` when `DATABUS_LOG_FORMAT=json`). Unrecognized values log a warning and fall back to `dev`.
* **DATABUS\_LOG\_DIR**: Optional directory path for persisting rotating server (`databus.log`) and HTTP access (`access.log`) logs (e.g. mounted as a Docker volume `- ./data/logs:/databus/logs`).
* **DATABUS\_LOG\_MAX\_SIZE**: Maximum size in bytes of each log file before rotation. Default is `10485760` (10 MiB).
* **DATABUS\_LOG\_MAX\_FILES**: Maximum number of rotated backup log files to retain. Default is `5`.
* **DATABUS\_ACCESS\_LOG\_FILE**: Optional explicit file path for persisting HTTP access logs (overrides `<DATABUS_LOG_DIR>/access.log`).
* **DATABUS\_VIRTUOSO\_URL**: Optional SPARQL endpoint URL used on startup to verify Virtuoso availability (defaults to `${DATABUS_DATABASE_URL}/sparql`).

The volumes of the Databus container are best left unchanged. The internal path of the volumes should not be altered. The ourside paths may be changed to any desired path. The keypair folder will store the private and public key of your Databus deployment. The users folder will hold a mini-database associating your OIDC users with Databus users.

### Lookup Container

The Lookup container runs the search ([DBpedia Lookup](https://github.com/dbpedia/dbpedia-lookup)). It needs no setup.

* Keep its port unpublished: Lookup's own API has no authentication. Search is available through the Databus at `/api/search`.
* `data/lookup/` needs no backup.
* Use one Lookup container per Databus.

#### Upgrading from Lookup 1.1

Earlier compose files mounted `search/servlet-config.yml` into the `lookup` container and published port 3004. To upgrade:

1. In the `lookup` service, set the image to `ghcr.io/dbpedia/lookup:1.2.0`, replace the config and index volumes with `./data/lookup/:/data`, and remove the `ports`. Or take the current `docker-compose.yml` from the repository.
2. Run `docker compose up -d`.
3. Delete the old index directory, usually `data/index/`. It is no longer used.

### GStore Container

The [GStore](https://dbpedia.gitbook.io/databus/v/gstore/) is a git-repository / triple store hybrid database. 
It stores chunks of RDF data both as files in a git repository 
and graphs in a triple store. This allows rollback of commits 
AND sending of SPARQL queries. The default GStore configuration 
operates with an internal git repository (can be changed to an 
external repository, please refer to the GStore documentation) 
and a Virtuoso triple store.

The GStore Container accepts the following environment variables:

* **VIRT\_USER**: The admin user of your virtuoso deployment
* **VIRT\_PASS**: The admin password of your virtuoso deployment
* **VIRT\_URI**: The uri of the virtuoso deployment. Keep this as is unless you want to host your virtuoso triple store elsewhere.

### Virtuoso Container

The [Virtuoso](https://virtuoso.openlinksw.com) container is the triple store database.

The Virtuoso Container accepts the following environment variables:

* **DBA\_PASSWORD**: Admin password
* **SPARQL\_UPDATE**: Needs to be set to true to allow updates
* **DEFAULT\_GRAPH**: Set this to your DATABUS\_RESOURCE\_BASE\_URL setting

## OIDC Configuration

### OIDC Client Configuration

Follow the documentation of your OIDC provider to configure a client. Connect the client to the deployed Databus instance by setting the following environment variables on Datbaus startup:

* **DATABUS\_OIDC\_ISSUER\_BASE\_URL**: The base URL of your OIDC provider
* **DATABUS\_OIDC\_CLIENT\_ID**: The client id of the configured client at the OIDC provider
* **DATABUS\_OIDC\_SECRET**: the client secret of the configured client at the OIDC provider

When configuring the client at the OIDC provider, you will be most likely asked to specify a callback URI for redirects after a login. The callback values need to be set to the following values:

**Callback** `https://databus.example.org/app/callback`

**Logout** `https://databus.example.org/app/logout`

**Login** `https://databus.example.org/app/login`

### OIDC Providers

Tested OIDC providers: Keycloak, Auth0, Microsoft Azure Active Directory
