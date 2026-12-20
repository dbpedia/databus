# Automated Publishing and Deployment Guide

This guide shows how to publish Databus metadata with the HTTP API and run a local Databus deployment with Virtuoso as the SPARQL backend. It is intended for repeatable data-engineering workflows, such as publishing a new release from a script or CI job.

## Prerequisites

- Docker and Docker Compose
- `curl`
- A stable, publicly reachable download URL for every distribution
- A Databus account and API key for publishing metadata

Databus stores metadata and checksums; it does not store the files referenced by `downloadURL`. Use immutable URLs whenever possible, such as a URL containing a release tag or commit identifier. Never put an API key in a committed file or a shell command that is saved in CI logs.

## 1. Prepare metadata

A version is represented as RDF JSON-LD. The following minimal example publishes one version with one distribution. Replace the placeholder account, identifiers, license and download URL before using it:

```json
{
  "@context": "https://databus.example.org/res/context.jsonld",
  "@graph": [
    {
      "@type": "Version",
      "@id": "https://databus.example.org/ACCOUNT/GROUP/ARTIFACT/2026-12-20",
      "title": "Example release",
      "description": "Example release published by automation.",
      "license": "https://creativecommons.org/licenses/by/4.0/",
      "distribution": [
        {
          "@type": "Part",
          "formatExtension": "ttl",
          "compression": "gz",
          "downloadURL": "https://example.org/releases/example-2026-12-20.ttl.gz"
        }
      ]
    }
  ]
}
```

Save the metadata as `version.jsonld`. The `@context` and resource base URL must belong to the Databus instance receiving the request. For production, use `https://databus.dbpedia.org`; for a local deployment, use `http://localhost:3000`.

Before publishing, verify that each URL is downloadable and stable:

```bash
curl --fail --location --head \
  https://example.org/releases/example-2026-12-20.ttl.gz
```

## 2. Publish metadata through the API

The `POST /api/register` endpoint accepts RDF JSON-LD and authenticates the request with the `X-API-KEY` header. Keep the key in an environment variable or a secret-store integration:

```bash
export DATABUS_URL="https://databus.example.org"
export DATABUS_API_KEY="replace-me-with-a-secret"

curl --fail-with-body --location \
  -X POST "$DATABUS_URL/api/register?fetch-file-properties=true&log-level=info" \
  -H "Accept: application/json" \
  -H "Content-Type: application/ld+json" \
  -H "X-API-KEY: $DATABUS_API_KEY" \
  --data-binary @version.jsonld
```

A successful response contains a JSON publish report. With `fetch-file-properties=true` (the default), the server checks distribution properties such as the file size and SHA-256 checksum. For large or private files, understand the deployment's access policy before changing this option to `false`.

Treat a successful HTTP request and an empty error log as separate checks in automation. A simple shell guard is:

```bash
report="$(curl --fail-with-body --silent --show-error --location \
  -X POST "$DATABUS_URL/api/register?log-level=error" \
  -H "Accept: application/json" \
  -H "Content-Type: application/ld+json" \
  -H "X-API-KEY: $DATABUS_API_KEY" \
  --data-binary @version.jsonld)"

printf '%s\n' "$report"
printf '%s\n' "$report" | grep -q '"log": \[\]' || {
  echo "Databus reported publication errors" >&2
  exit 1
}
```

For a complete request and response schema, open the instance's **API** page or the OpenAPI specification served by the repository. The API documents the supported query parameters, response formats and authentication requirements for the running version.

## 3. Verify the published version

Fetch the resource back using content negotiation. This verifies that the metadata was persisted and can be read independently of the publish request:

```bash
curl --fail --location \
  -H "Accept: text/turtle" \
  "$DATABUS_URL/ACCOUNT/GROUP/ARTIFACT/2026-12-20"
```

For a machine-readable check, query the instance's SPARQL endpoint for its distributions:

```bash
curl --fail --silent --show-error \
  --get "$DATABUS_URL/repo/sparql" \
  --data-urlencode 'query=PREFIX dcat: <http://www.w3.org/ns/dcat#>
SELECT ?file WHERE {
  <https://databus.example.org/ACCOUNT/GROUP/ARTIFACT/2026-12-20>
    dcat:distribution ?distribution .
  ?distribution dcat:downloadURL ?file .
}' \
  -H 'Accept: text/csv'
```

Use the actual resource base URL in the query. Do not treat a reachable metadata endpoint as proof that every distribution is downloadable; check the distribution URLs separately.

## 4. Run Databus locally with Virtuoso

The repository's `docker-compose.yml` starts the Databus application together with Lookup, GStore and Virtuoso. Create a local `.env` file from the repository's example or deployment configuration, supplying local-only values for the required variables. Do not commit `.env`, API keys, OIDC secrets or generated data directories.

At minimum, configure the local resource base URL and a Virtuoso password. The compose file connects the services as follows:

- Databus web/API: `http://localhost:3000`
- GStore: `http://localhost:3002`
- Virtuoso SPARQL UI: `http://localhost:3003`

Start the stack:

```bash
docker compose up -d
```

Wait until the services are healthy, then check the Databus API:

```bash
curl --fail --silent --show-error \
  -H 'Accept: application/json' \
  http://localhost:3000/api/ >/dev/null
```

To publish locally, set the resource base URL to `http://localhost:3000`, create an account/API key in the local deployment according to its authentication configuration, and use the same `POST /api/register` request shown above. The local deployment is for development and testing; do not use it as a production backup or publish sensitive metadata without configuring authentication and network exposure deliberately.

## 5. CI/CD recommendations

A publishing job should:

1. Generate metadata from the release being published.
2. Validate JSON and required identifiers before contacting Databus.
3. Check distribution URLs and calculate checksums where appropriate.
4. Read the API key from the CI secret store.
5. Publish with `curl --fail-with-body`.
6. Fail when the publish report contains errors.
7. Fetch the resulting version and verify its distributions.
8. Store the response as a build artifact without exposing the API key.

Prefer publishing to a development Databus first. Promote the same immutable metadata to production only after the development verification and maintainer/deployment approval have completed.

## Related documentation

- [Data Publishing Guide](publish-guide.md)
- [Databus API](../usage/api/README.md)
- [Data Download Guide](data-download-guide.md)
- [Running Your Own Databus Server](../running-your-own-databus-server/running-own-server.md)
