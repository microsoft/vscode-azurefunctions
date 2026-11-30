---
applyTo: "src/azureInvoke/**,test/azureInvoke/**"
---

# Azure Invoke instructions

Azure Invoke is a framework for testing REST APIs and Azure Functions triggers in VS Code. It currently supports local HTTP requests. A collection holds saved invocations, and later requests can reuse values from earlier responses. Users export a collection to a file to rerun the workflow later.

## Organizing principles

- Keep saved shapes and type guards in `src/azureInvoke/models/` so the extension and a browser bundle can share them. Put trigger-specific execution under `src/azureInvoke/triggers/<kind>/`, not in the models.
- HTTP is the only supported trigger today. Use the first non-HTTP trigger to work out where shared code ends and trigger-specific work begins. Do not add placeholder models or folders.

## Components

- **Collection**: `src/azureInvoke/InvocationCollection.ts`. Saved definitions for this VS Code session: name, URL, method, headers, query, body, group, and dependency links. Validates every save as a whole (unique IDs, no cycles, no missing prerequisites) and always returns copies. Knows nothing about HTTP transport or run results. Fires `onDidChange`.
- **Shared models**: `src/azureInvoke/models/` holds the saved schema. `collectionSchema.ts` and `httpSchema.ts` export the current collection and HTTP invocation schemas, limits, and types, which they take from versioned files such as `httpSchemaV1.ts`. See [Collection file versioning](#collection-file-versioning).
- **Collection helpers**: `httpInvocation.ts` validates and copies invocations and plans chains. `planInvocationChain` lists each prerequisite once, before the requests that need it, and always puts the target last. `collectionFile.ts` reads and writes collection files using the schemas in `models/`.

## Rules

- Validate before storing; return copies, never stored objects.
- Keep models browser-safe: no Node or vscode imports and no imports from outside `models/`.
- `src/azureInvoke` never imports from `tree`, `commands`, `webviews`, or `chat`.

## Collection file versioning

### Where the schema lives

The saved format is defined once, in `src/azureInvoke/models/`. Import from there instead of restating a field or a limit anywhere else. Each schema has two kinds of file:

- **Versioned files**, such as `collectionSchemaV1.ts` and `httpSchemaV1.ts`, hold one version's schema and the limits and rules that schema enforces. A versioned file is frozen once the next version exists.
- **Current files**, `collectionSchema.ts` and `httpSchema.ts`, point at the newest versioned file. They export the current schemas, limits, types, guards, and helpers, plus the version history and `currentCollectionVersion`.

Code outside `models/` imports only from the current files. The one exception is `collectionFile.ts`, which reads every version it supports, so it imports each versioned schema it accepts.

- `collectionSchema.ts`: the file's outer `{ version, invocations }` object and the fields every invocation shares (`id`, `name`, `group`).
- `httpSchema.ts`: the HTTP invocation and request, and named limits such as `maxRequestBodyBytes`. `HttpInvocation`, `HttpRequest`, and the other saved types are inferred from it. `isHttpInvocation` and `isHttpRequest` check against it.

### How versions are managed

- **Read every version, write only the current one.** Loading accepts every version this build knows and upgrades an older file step by step to the current shape. Saving always writes `currentCollectionVersion`. Code outside `models/` and `collectionFile.ts` only ever sees the current shape.
- **Old schemas are frozen.** Each version lives in its own file, such as `httpSchemaV1.ts`. When a new version is added, it gets a new file, and the old file never changes again. An upgrade function turns the old shape into the new one, and the current file points at the newest version.
- **Bump the version that owns the changed fields**, even for optional additions. Without an HTTP schema version bump, for example, an older build could silently drop a new `expect` field when saving a collection.
- **Reject the whole file** if its file version, any trigger, or any trigger schema version is unsupported. Never load part of it.

### Changing the schema

1. Add a versioned schema file, such as `httpSchemaV2.ts`, and leave the old schema unchanged.
2. Point the corresponding current module at the new schema and update its version history. An HTTP-only change bumps `currentHttpSchemaVersion`, not `currentCollectionVersion`.
3. In `collectionFile.ts`, validate older entries against their original schemas and upgrade them before returning them to callers.
4. Add a fixture for the new format. Fixture names start with the collection version and can include a suffix for trigger versions, such as `v1-http-v2.json`. Update the expected fixtures to match what the current build writes.
5. Run the "every saved collection format version still loads" test in `invocationCollection.test.ts`.

Once a format ships, never edit or delete its input fixture. Unreleased format changes can update the existing fixture without a version bump.

### File and trigger versions

The top-level `version` covers the collection envelope and shared invocation fields. Each saved invocation requires a `trigger` and `schemaVersion` that select its trigger-specific schema. A collection with `"version": 1` currently contains entries with `"trigger": "http"` and `"schemaVersion": 1`. HTTP bindings are part of the HTTP schema.

The tags stay in the file format; code outside `collectionFile.ts` uses the in-memory HTTP invocation shape.

## Tests

Use the [Azure Invoke test overview](../../test/azureInvoke/README.md) to find the right suite. Update its links and summaries in the same change when adding, removing, or renaming a test file or changing what a suite covers. Keep it at suite level and omit test counts.

Group related cases and give assertion regexes descriptive names. Keep suite-specific expectations local and share cross-suite expectations in `test/azureInvoke/invokeTestExpectations.ts`. Keep expected values independent of production validators so tests can catch changes to the contract.

`test/azureInvoke/*.test.ts`, one suite per area, with fixtures in `azureInvokeTestUtils.ts`:

- `createInvoke()` builds an isolated collection; dispose it in `finally`.
- `useInvokeTestServer()` runs a local HTTP server for the suite; `testServer` exposes its URL and request counters.

Run `npm run build:esbuild`, then `npx vscode-test --grep "Azure Invoke"`.
