# Release Note Style Guide

How to write the notes for a Databus release on GitHub.

## Principles

* **Short.** A reader should take in the whole note in under a minute.
* **About issues, not commits.** Say what was broken or missing and that it now works. Leave out how the code changed.
* **Written for the people who run or use the Databus.** Leave out internal refactors, dependency cleanups, CI changes and new tests unless they change what users or operators see.
* **No emojis.**

## Structure

```markdown
# Databus <version>

## Fixes

- **<Short title of the issue>** (#<PR>): <One or two sentences: what went wrong before, and that it is fixed now.>

## Features

- **<Short title>** (#<PR>): <What users can now do.>

## Upgrade Note

<Only if operators need to do something: a removed tool, a changed config key, a migration.>

**Full Changelog**: https://github.com/dbpedia/databus/compare/<previous>...<version>
```

* Leave out any section that has no entries.
* Put Fixes before Features in a patch release (`x.y.Z`), and Features first in a minor or major release.
* Link the PR number when there is one.
* End with the Full Changelog link every time.

## Writing entries

* Make the bold title name the symptom or the capability, for example "Faceted search with many artifacts", not "Refactor query builder".
* Describe the problem the way a user would notice it ("timeouts", "query rejected"), then mention the fix in a few words at most.
* Name versions of third-party software when they matter (for example "Virtuoso 7.2.18").
* For security releases, name the component that was updated and the version, without going into exploit details.

## Upgrade notes

Add an Upgrade Note whenever a release can break an existing deployment, even if the change looks small. Examples:

* A tool is removed from the Docker image (for example `curl`)
* A configuration variable is renamed or removed
* Metric names or labels change
* Data or a database graph has to be migrated

Say what changed and what the operator needs to do.

## Example

```markdown
# Databus 2.1.5

## Fixes

- **Faceted search with many artifacts** (#282): Selecting many artifacts no longer causes Virtuoso stack overflows or timeouts. The artifacts are now batched into a single `VALUES` query.
- **Virtuoso 7.2.18 compatibility** (#278): Fixed a latest-version subquery that newer Virtuoso versions rejected as invalid syntax.
- **Markdown rendering**: `markdown-it` is pinned to 15.0.3 so an upstream breaking change can't affect the web UI.

## Upgrade Note

The Docker image no longer includes `curl`. If your healthchecks run `curl` inside the container, update them.

**Full Changelog**: https://github.com/dbpedia/databus/compare/2.1.4...2.1.5
```

## Changelog in the docs

[release-notes.md](release-notes.md) keeps a shorter list per version. Add the release's entries there too, and file them under the version tag that actually contains the change.
