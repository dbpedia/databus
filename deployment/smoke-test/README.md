# Post-deployment smoke test

Checks that a deployed Databus works end to end, the way a user would use it. A run:

1. logs in as a Keycloak test user through the normal login page
2. creates a fresh account and an API key
3. publishes a few test resources with that key, reads them back as JSON-LD and through SPARQL, downloads a file, and deletes everything again
4. revokes the key and deletes the account

Along the way it checks the web UI and that requests without a valid login or key are rejected.

Use it after every deployment. A GitHub workflow also runs it daily against staging and production (see [CI](#ci)).

It is TypeScript that Node runs directly: Node 22.18 or newer (CI uses 26), no `npm install`, no build.

```bash
SMOKE_TEST_BASE_URL=https://databus.dev.dbpedia.link \
SMOKE_TEST_USERNAME=databus-smoke-test \
SMOKE_TEST_PASSWORD='<password of the test user>' \
SMOKE_TEST_ENVIRONMENT=staging \
node deployment/smoke-test/run.ts
```

Shorter, from `deployment/`: `make smoke-staging`, `make smoke-production` or `make smoke URL=<databus-url>`.
They ask for the password unless `SMOKE_TEST_PASSWORD` is set, and `make smoke-check` runs the type
check and the unit tests. `deployment/smoke-test.sh <databus-url> [count-wait-seconds]` also still works.
It reads the username and the password from the environment.

## Contents

- [What a run checks](#what-a-run-checks)
- [What a run changes](#what-a-run-changes)
- [Settings](#settings)
- [Exit codes and output](#exit-codes-and-output)
- [The report](#the-report)
- [Keycloak test user](#keycloak-test-user)
- [CI](#ci)
- [Coverage](#coverage)
- [Developing the runner](#developing-the-runner)

## What a run checks

Checks run in this order. When a check fails, the checks that need its result are reported as
SKIPPED instead of failing as well. If the login fails, for example, everything that needs the account
is skipped, but the UI checks still run.

| Phase | Checks |
|---|---|
| preflight | The Databus answers. Its version is read from the API page. |
| ui | `/`, `/sparql` and `/api/` render HTML. The application bundle, the site CSS, jQuery, AngularJS and `/res/context.jsonld` are served with a body. |
| login | Logs in as the test user: `/app/login` → Keycloak login form → back to `/app/callback` → Databus session. Tried once, never retried. Then the login and logout redirects: without `redirectUrl` or with one on another site (`https://smoke-test.invalid/`, `//smoke-test.invalid/`) they go to `/`, a same-origin one like `/sparql` is kept. Logout is probed without the session cookie. |
| sweep | Removes `smoke-*` accounts of the test user left by crashed runs (older than `SMOKE_TEST_STALE_MINUTES`). |
| account | Account creation without login gives 401. Creates the account `smoke-<utc>-<hex>` (it then exists) and an API key for it. |
| publish | Through `POST /api/publish` with the new key: the group with artifact A version 1.0.0, then version 2.0.0 of artifact A, then artifact B with version 1.0.0. |
| read | The group's JSON-LD lists artifacts A and B. Artifact A lists both versions. Every version has the published distribution (download URL, format, sha256). |
| sparql | `/sparql` returns exactly the two versions of artifact A, and all six resources of the run. |
| search | `/api/search` (the Lookup index), filtered to the run's account, finds all six resources of the run. |
| auth | Publishing and deleting without `x-api-key` gives 401. Publishing with an unknown key gives 401 or 403. Nothing changes. |
| downloads | The file URI of artifact B 1.0.0 answers 307 with `Location` set to the download URL. Its `databus:downloadCount` then goes up. |
| delete | Bottom-up, as the API requires. Deleting 1.0.0 of A keeps 2.0.0. Deleting A while it still has a version gives 409. Deleting 2.0.0 and then A removes A and keeps B. Deleting the group while B still exists gives 409. Deleting B's version, B and the group leaves nothing. Every step is checked over JSON-LD (200/404) and over SPARQL. Finally `/api/search` must no longer find any of the six resources; skipped if search never found them. |
| account | Revokes the API key: a publish with it then gives 401. Deletes the account: it then gives 404. |
| cleanup | Always runs, also after failures or Ctrl-C, and removes whatever is left of the run. |

Changes are not always visible in queries at once, so every read-after-write check retries until
`SMOKE_TEST_INDEX_TIMEOUT` before it fails. The download count is only written every
`METRICS_FLUSH_INTERVAL` seconds (server setting, default 60), so that check waits up to
`SMOKE_TEST_COUNT_WAIT`.

## What a run changes

Each run works in its own new account and removes it at the end:

```
<base>/smoke-<yyyymmddHHMMss UTC>-<6 hex>                       account, created and deleted by the run
       .../smoke-group                                          group
       .../smoke-group/smoke-a/1.0.0, .../smoke-a/2.0.0         artifact A and its versions
       .../smoke-group/smoke-b/1.0.0                            artifact B and its version
```

- Every run uses a new account name, so two runs never touch each other's resources, and no names have to be reserved on the server.
- The runner refuses any write outside the account it created, or the stale accounts the sweep picked: such a request fails its check and is never sent. The server also refuses changes to accounts the test user does not own.
- The distributions point at [fixtures/smoke-file.ttl](fixtures/smoke-file.ttl) on GitHub. The server does not fetch the file when publishing, because size and checksum are included. The redirect check does not follow the redirect.
- Each run adds one download to its own test file, which is deleted with the run. Download counts of real data are never touched.
- Cleanup uses the login session, which owns the account, so it works even after the key is gone. An account is only deleted once nothing is left under it, so no group is ever orphaned.
- If cleanup fails (for example the server went down mid-run), the report lists the leftovers and the run fails. The next run's sweep removes `smoke-*` accounts of the test user that are older than `SMOKE_TEST_STALE_MINUTES`. It finds them on the user's own settings page, so other users' accounts are never touched.
- Pressing Ctrl-C once skips the remaining checks and still cleans up. Pressing it a second time exits immediately and leaves the leftovers to the next run.

## Settings

Each setting is an environment variable. The same setting can be passed as a flag: lower case, dashes,
no prefix, e.g. `--count-wait 120` or `--download-counts=false`. A flag wins over the variable.

| Variable | Default | Meaning |
|---|---|---|
| `SMOKE_TEST_BASE_URL` | required | URL of the Databus under test |
| `SMOKE_TEST_USERNAME` | required | Username of the Keycloak test user |
| `SMOKE_TEST_PASSWORD` | required | Its password. Never printed or written to the report. The session cookie and the run's API key are hidden too. |
| `SMOKE_TEST_ENVIRONMENT` | `custom` | Label in the report, e.g. `staging` or `production` |
| `SMOKE_TEST_TIMEOUT` | `20` | Seconds per HTTP request |
| `SMOKE_TEST_RETRIES` | `2` | Extra attempts on network errors and 5xx answers. The login is never retried. |
| `SMOKE_TEST_INDEX_TIMEOUT` | `30` | Seconds to wait for a change to show up in JSON-LD, SPARQL and search |
| `SMOKE_TEST_COUNT_WAIT` | `90` | Seconds to wait for a download to be counted. Must be longer than the server's `METRICS_FLUSH_INTERVAL`. |
| `SMOKE_TEST_DOWNLOAD_COUNTS` | `true` | `false` skips the download-counting check, for instances without counting |
| `SMOKE_TEST_DOWNLOAD_URL` | the fixture on GitHub | Download URL of the test distribution |
| `SMOKE_TEST_STALE_MINUTES` | `60` | Leftover `smoke-*` accounts older than this are removed at the start |
| `SMOKE_TEST_REPORT_DIR` | `smoke-report/<environment>-<timestamp>` | Where the report is written |
| `SMOKE_TEST_FAIL_AFTER` | none | Test hook: `publish` fails on purpose after publishing, to try out cleanup |

`node deployment/smoke-test/run.ts --help` prints the same list. The settings of the first version,
`SMOKE_TEST_ACCOUNT` and `SMOKE_TEST_API_KEY`, are no longer used; the runner warns if they are set.

## Exit codes and output

| Code | Meaning |
|---|---|
| 0 | All checks passed or were skipped |
| 1 | At least one check failed. This includes a failed login, failed cleanup and interrupted runs. |
| 2 | Invalid configuration. No request was sent. |

Every check prints one line: `[PASS]`, `[FAIL] … (reason)` or `[SKIP] … (reason)`. The run ends
with the overall result and the path of the report:

```
[PASS] Log in as the test user through the identity provider
[FAIL] Download is counted (download was not counted within 90s (count still 0))
...
Overall: FAIL (1 failed: Download is counted)
Report: smoke-report/staging-20261202101112/report.md
```

A failed login names the step that failed:

| Step | Meaning |
|---|---|
| `start` | `/app/login` did not redirect to the identity provider |
| `login form` | Keycloak showed a page without a login form, e.g. a required action or a changed theme. The page title is shown. |
| `credentials` | Keycloak did not let the user through. Its message is shown, e.g. "Invalid username or password." |
| `callback` / `session` | Back at the Databus, but no session was created. This usually means a client or redirect-URI misconfiguration. |

## The report

Each run writes two files to the report directory:

- `report.md`: target, environment, Databus version, start and end time (UTC), counts, then one table row per check with phase, result, duration and error details, and any leftover resources.
- `report.json`: the same data for tools: `{ target, environment, databusVersion, startedAt, finishedAt, status, checks: [{ name, phase, status, durationMs, error? }], leftovers }`.

In GitHub Actions the Markdown report also appears on the run's summary page, and both files are
uploaded as the artifact `smoke-report-<environment>-<run id>`.

## Keycloak test user

Staging and production both log in through the realm `dbpedia` at https://auth.dbpedia.org. Users belong
to the realm, so one test user works for both. In the Keycloak admin console, realm `dbpedia`:

1. **Users → Add user**, e.g. `databus-smoke-test`:
   - Fill in email, first name and last name, so Keycloak never asks for them at login.
   - Turn **Email verified** on.
   - Leave **Required user actions** empty.
2. **Credentials → Set password:** a long random password, with **Temporary** off.
3. **Make sure nothing puts an extra screen in front of the login:**
   - no default required actions (Authentication → Required actions)
   - no *Expire Password* policy
   - no enforced OTP for this user
4. **Try it once by hand:** in a private browser window, open `<databus>/app/login`. You should come back logged in with no prompt besides the password.

The user needs no Databus account: each run creates and deletes its own. If an instance runs in private
mode (`DATABUS_PRIVATE_MODE=true`), the user also needs the client role from `DATABUS_OIDC_REQUIRED_ROLE`.

If the password leaks, change it in Keycloak and in the GitHub Environments. To stop all runs, disable
the user.

## CI

[.github/workflows/smoke-tests.yml](../../.github/workflows/smoke-tests.yml) type-checks and unit-tests
the runner, then runs the smoke test:

- **After a deployment:** Actions → *Smoke tests* → *Run workflow*. Choose `staging`, `production` or `both`.
- **Daily** at 05:17 UTC, against both instances.

Each instance gets its own job, its own result and its own report. Manual and scheduled runs for the
same instance wait for each other instead of overlapping. GitHub only runs `schedule` and offers
*Run workflow* for workflow files on the default branch (`main`).

### Setup

Under the repository's **Settings → Environments**, create two environments:

| Environment | Secrets | Variable | Deployment branches |
|---|---|---|---|
| `smoke-staging` | `SMOKE_TEST_USERNAME`, `SMOKE_TEST_PASSWORD` | `SMOKE_TEST_BASE_URL` = `https://databus.dev.dbpedia.link` | `dev` and `main` |
| `smoke-production` | `SMOKE_TEST_USERNAME`, `SMOKE_TEST_PASSWORD` | `SMOKE_TEST_BASE_URL` = `https://databus.dbpedia.org` | `main` |

`main` must be allowed in both, because scheduled runs always start from the default branch. Leave
*Required reviewers* off, or the daily run waits for an approval. Environments are free for public
repositories.

### Post-deployment runbook

1. Deploy.
2. Run the *Smoke tests* workflow for the instance you deployed.
3. Link the workflow run, which holds the report, in the release or deployment notes.
4. If it fails, open the report artifact. The failed check names the request, the expected and the actual answer. Fix it or roll back, then run the workflow again.

A failed daily run sends the usual GitHub workflow-failure notification.

## Coverage

How this suite relates to the other tests in the repository, and to the tasks of issue #289. **New** marks
checks no earlier test ran against a live deployment.

| Area (issue #289) | Before | This suite |
|---|---|---|
| Review existing tests | `deployment/smoke-test.sh` (UI 200, `ASK {}` 200, redirect 307, download counted, on a hand-picked file); `server/app/image-tests/smoke.js` (pages, assets, SPARQL/search proxy and auth rejection, against a locally built container); `server/app/tests/*` (API integration tests against a local server with an embedded store, not a deployment) | This table |
| Login through the identity provider | no | **New**: login phase |
| Account and API key creation, revocation, deletion | integration tests only (no real login) | **New**: account phases |
| Create group by publishing artifact + version | integration tests only | **New**: publish phase |
| Additional artifact in the same group | integration tests only | **New**: publish B |
| Second version of an artifact | integration tests only | **New**: publish A 2.0.0 |
| Group metadata lists its artifacts | no | **New**: read phase |
| Artifact metadata lists its versions | no | **New**: read phase |
| Version metadata lists its distributions | no | **New**: read phase |
| Both versions accessible and correct | no | **New**: read + sparql phases |
| Delete a version, others unaffected | integration tests only | **New**: delete 1.0.0, 2.0.0 stays |
| Delete an artifact and its versions | integration tests only | **New**: 409 while versions exist, then bottom-up delete |
| Delete a group | integration tests only | **New**: 409 while artifacts exist, then delete |
| Login and logout redirects | integration tests only | **New**: login phase (no open redirect, `/` fallback) |
| Authentication and authorization | container tests (401 without key) | Real login; authenticated publish and delete; 401 without login or key; 401/403 with an unknown key; 401 with a revoked key |
| SPARQL returns published metadata | `ASK {}` answers | **New**: exact versions and all resources of the run |
| Published and deleted resources reflected in SPARQL | no | **New**: after every publish and delete |
| File download redirects | 307 on a fixed file | 307 and `Location` equals the published download URL, on the run's own file |
| Web UI and frontend assets | UI 200; assets only in container tests | Pages and assets on the live deployment |
| Download counting | yes, on a fixed file | On the run's own file; can be switched off |
| Test account, no user data touched, cleanup, report, docs, staging + production, post-deploy step | no | See the sections above |

The container tests (`npm run test:image` in `server/`) and the integration tests (`npm test`) stay as
they are. They test a build. This suite tests a deployment.

## Developing the runner

The runner does not import anything from `server/`; it talks to the Databus only over HTTP. It is
TypeScript limited to what Node can run by stripping the types: ES modules, `.ts` import paths, no enums
or namespaces, `import type` for types. `tsconfig.json` enforces this.

```bash
cd deployment/smoke-test
npm install          # only for the type check: typescript and @types/node
npm run typecheck    # tsc --noEmit
npm test             # node --test, no install needed
```

```
run.ts            entry point: settings, phases, report, exit code
lib/config.ts     settings and flags
lib/http.ts       fetch with timeout, retries, cookie jar, redaction of secrets, write guard
lib/login.ts      scripted browser login through Keycloak
lib/scope.ts      allows writes only for the run's own smoke-test account (and stale ones being swept)
lib/checks.ts     PASS / FAIL / SKIPPED, dependencies, interrupt
lib/databus.ts    polling, existence checks, SPARQL lookups, account calls, bottom-up delete
lib/resources.ts  names and publish documents of the test resources
lib/report.ts     report.json, report.md, GitHub step summary
lib/types.ts      shared types (Context, RunState)
suites/           ui, account, redirects, lifecycle (publish, read, sparql, delete), auth, downloads, cleanup
test/             unit tests against a stub server and a fake Databus + Keycloak
```

The unit tests run the runner against [test/fake-databus.ts](test/fake-databus.ts), a small HTTP server
that answers like the Databus and Keycloak do. It covers the login, account, API key, publish and cleanup
paths, including failures. The fake only checks the runner's own logic. Whether the real Databus behaves
that way is what a run against staging shows.
