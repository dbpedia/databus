# Post-deployment smoke test (see smoke-test/README.md).
#
#   make smoke-staging                 full run against staging
#   make smoke-production              full run against production
#   make smoke URL=https://...         full run against any Databus
#   make smoke-check                   type check and unit tests of the runner
#
# Asks for the test user's password unless SMOKE_TEST_PASSWORD is set. Any other SMOKE_TEST_*
# variable in the environment is passed through, e.g.  SMOKE_TEST_COUNT_WAIT=120 make smoke-staging

SHELL := bash
.SHELLFLAGS := -eu -o pipefail -c
.DEFAULT_GOAL := help

STAGING_URL    := https://databus.dev.dbpedia.link
PRODUCTION_URL := https://databus.dbpedia.org
SMOKE_TEST_USERNAME ?= databus-smoke-test
RUNNER := smoke-test

.PHONY: help smoke smoke-staging smoke-production smoke-check

help:
	@sed -n '3,9p' Makefile | sed 's/^# \{0,1\}//'

smoke-staging:
	@$(MAKE) --no-print-directory smoke URL=$(STAGING_URL) ENVIRONMENT=staging

smoke-production:
	@$(MAKE) --no-print-directory smoke URL=$(PRODUCTION_URL) ENVIRONMENT=production

# The password is read without echo and handed to this one run only.
smoke:
	@if [ -z "$(URL)" ]; then echo "Usage: make smoke URL=<databus-url> [ENVIRONMENT=<label>]"; exit 2; fi
	@password="$${SMOKE_TEST_PASSWORD:-}"; \
	if [ -z "$$password" ]; then IFS= read -rsp "Password for $(SMOKE_TEST_USERNAME): " password; echo; fi; \
	SMOKE_TEST_BASE_URL='$(URL)' \
	SMOKE_TEST_USERNAME='$(SMOKE_TEST_USERNAME)' \
	SMOKE_TEST_PASSWORD="$$password" \
	SMOKE_TEST_ENVIRONMENT='$(or $(ENVIRONMENT),custom)' \
	node $(RUNNER)/run.ts

smoke-check:
	cd $(RUNNER) && npm ci --no-audit --no-fund && npm run typecheck && npm test
