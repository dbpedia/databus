
# Install Instructions

## Starting a local Databus

To start a local Databus instance

```
docker compose up
```

## Smoke test after a deployment

Run the post-deployment smoke test against the deployed instance. See [smoke-test/README.md](smoke-test/README.md) for setup, settings and the report.

```
make smoke-staging        # or: make smoke-production, make smoke URL=<databus-url>
```

It asks for the password of the Keycloak test user `databus-smoke-test`.
