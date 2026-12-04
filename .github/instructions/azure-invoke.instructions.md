---
applyTo: "src/azureInvoke/**,test/azureInvoke/**"
---

# Azure Invoke instructions

Azure Invoke is a framework for testing REST APIs and Azure Functions triggers in VS Code. It currently supports local HTTP requests. A collection holds saved invocations, and later requests can reuse values from earlier responses. Users export a collection to a file to rerun the workflow later.

## Organizing principles

- Keep saved shapes and type guards in `src/azureInvoke/models/` so the extension and a browser bundle can share them. Put trigger-specific execution under `src/azureInvoke/triggers/<kind>/`. For example, HTTP URL substitution and transport belong in `triggers/http/`, not in the model.
- HTTP is the only supported trigger today. Use the first non-HTTP trigger to work out where shared code ends and trigger-specific work begins. Do not add placeholder models or folders.

## Components

- **Collection**: `src/azureInvoke/InvocationCollection.ts`. Saved definitions for this VS Code session: name, URL, method, headers, query, body, group, and dependency links. Validates every save as a whole (unique IDs, no cycles, no missing prerequisites) and always returns copies. Knows nothing about HTTP transport or run results. Fires `onDidChange`.
- **Shared models**: `src/azureInvoke/models/` holds the saved schema. `collectionSchema.ts` and `azInvokeHttpSchema.ts` export the current collection and HTTP invocation schemas, limits, and types, which they take from versioned files such as `azInvokeHttpSchemaV1.ts`. `azInvokeHttpRunModel.ts` defines HTTP run results and messages, which are never saved. See [Collection file versioning](#collection-file-versioning).
- **Trigger execution**: `src/azureInvoke/triggers/http/` contains HTTP-specific execution code. `validateRequestTemplate.ts` checks templates before prerequisites run; `resolveRequestBindings.ts` fills in values at send time. They share placeholder, URL authority, and JSON body rules in `requestTemplateRules.ts`. Preflight and transport use `prepareAzInvokeHttpRequest.ts` to validate the request and assemble its URL and headers. `sendHttpRequest.ts` enforces loopback at send time and handles transport errors. Add sibling folders as new triggers ship.
- **Collection helpers**: `httpInvocation.ts` validates and copies invocations and plans chains. `planInvocationChain` lists each prerequisite once, before the requests that need it, and always puts the target last. `collectionFile.ts` reads and writes collection files using the schemas in `models/`.

## Request bindings

A binding has a variable `name`, a source invocation ID `sourceId`, and a selector `pointer`. It supplies a value for `{{name}}` from the source invocation's result.

Each binding makes its `sourceId` a prerequisite because the request needs that result. There's no need to list the same ID in `dependsOn`. Use `dependsOn` when a request needs to wait for another invocation without reading its output. `getRequestDependencies` combines both sources into one list of unique prerequisite IDs for the chain planner.

Binding names are case-sensitive and use 1 to 64 ASCII letters, digits, underscores, or hyphens. A digit can come first, but a hyphen cannot. For example, `{{2fa-code}}` is valid. These names are local aliases, so they do not have to match the field names in the API response. `guid` is reserved.

Run `validateRequestTemplate` on every request in a chain before any of them is sent. Preflight checks for a fixed HTTP(S) authority, known variable names, valid field names, and valid JSON when a JSON body uses placeholders. It prepares the request with stand-in values, so it cannot catch a missing field or an unusable value in a real result. The HTTP transport rejects targets that are not loopback.

At send time, `resolveRequestBindings` reads the prerequisite results it is given:

| Selector | Reads |
| --- | --- |
| `/body` or `/body/...` | The JSON response body or a field within it |
| `/request/body` or `/request/body/...` | The JSON request body that was sent, after substitution |
| `/headers/<name>` | A response header by name, case-insensitive |
| `/status` | The numeric HTTP response status |

Response selectors start at the top level. Use `/body/id` for a response field, not `/response/body/id`. There is no `/response` prefix.

Selectors can walk object properties and array indexes, such as `/body/items/0/id`. Use `~1` for `/` and `~0` for `~` in key names. A selector fails if a field is missing or the body it reads is not valid JSON. The resolver parses each source body only when a selector needs it and reuses the parsed value within that request.

- URL variables are percent-encoded. They cannot change the destination, and `.` and `..` are rejected as substitution values in the URL.
- Route placeholders that Invoke does not fill in, such as `{id}`, `%7Bid%7D`, or `/:id`, are rejected by `validateRequestTemplate` on the template as typed, never after linked values are filled in. A linked value may contain braces, such as a braced GUID. For example, `/api/items/{{itemId}}` with itemId `{abc}` is sent as `/api/items/%7Babc%7D`, while a typed `/api/items/{id}` is rejected. Do not re-add this check to `prepareAzInvokeHttpRequest` or any other send-time step, and do not add a send path that skips `validateRequestTemplate`.
- Text bodies and enabled query and header values accept strings, numbers, and booleans. Placeholders go in values, not field names. Disabled entries are left alone.
- Invoke does not send bodies with GET or HEAD. A send with a nonempty body fails preflight before any prerequisite runs.
- Quote placeholders in JSON. A placeholder that fills an entire JSON string keeps the selected value's type, including objects, arrays, and `null`. A placeholder embedded in a longer string stays text and must select a string, number, or boolean.
- `{{guid}}` generates one UUID per resolved request, shared by every use in that request. For example, a create request can send `{"clientId":"{{guid}}"}` and get back `204 No Content`. A follow-up lookup can bind to `/request/body/clientId` on the create invocation to reuse the UUID it sent. A new `{{guid}}` in the follow-up would generate a different UUID.

For example, if `get-account` returns `{"active":false}`, a dependent request can bind `{"name":"active","sourceId":"get-account","pointer":"/body/active"}`. Its body template `{"active":"{{active}}","label":"active={{active}}"}` resolves to `{"active":false,"label":"active=false"}`.

The resolver returns a new request and never writes substituted values back into the saved template.

## Rules

- Rely on Azure Tools' built-in telemetry masking; do not set `maskEntireErrorMessage`. Throw fixed, localized messages, replace transport or third-party errors where they are thrown (see `getRequestError` in `sendHttpRequest.ts`), and add any user value that can reach an error to `context.valuesToMask`.
- Only loopback targets (`localhost`, `127.x.x.x`, `[::1]`) can be sent.
- Send through an empty `@azure/core-rest-pipeline` pipeline with `createDefaultHttpClient()`, not `createGenericClient`. Its default policies would send loopback requests, function keys included, through `HTTPS_PROXY`, and would change the user's request (for example, overwrite `Accept-Language` or add `x-ms-client-request-id`). Sent requests must match what the user wrote, with no retries or redirects.
- Validate before storing or sending; return copies, never stored objects.
- Keep models browser-safe: no Node or vscode imports and no imports from outside `models/`.
- `src/azureInvoke` never imports from `tree`, `commands`, `webviews`, or `chat`.

## Collection file versioning

### Where the schema lives

The saved format is defined once, in `src/azureInvoke/models/`. Import from there instead of restating a field or a limit anywhere else. Each schema has two kinds of file:

- **Versioned files**, such as `collectionSchemaV1.ts` and `azInvokeHttpSchemaV1.ts`, hold one version's schema and the limits and rules that schema enforces. A versioned file is frozen once the next version exists.
- **Current files**, `collectionSchema.ts` and `azInvokeHttpSchema.ts`, point at the newest versioned file. They export the current schemas, limits, types, guards, and helpers, plus the version history and `currentCollectionVersion`.

Code outside `models/` imports only from the current files. The one exception is `collectionFile.ts`, which reads every version it supports, so it imports each versioned schema it accepts.

- `collectionSchema.ts`: the file's outer `{ version, invocations }` object and the fields every invocation shares (`id`, `name`, `group`).
- `azInvokeHttpSchema.ts`: the HTTP invocation and request, and named limits such as `maxRequestBodyBytes`. `HttpInvocation`, `AzInvokeHttpRequest`, and the other saved types are inferred from it. `isHttpInvocation` and `isAzInvokeHttpRequest` check against it.

### How versions are managed

- **Read every version, write only the current one.** Loading accepts every version this build knows and upgrades an older file step by step to the current shape. Saving always writes `currentCollectionVersion`. Code outside `models/` and `collectionFile.ts` only ever sees the current shape.
- **Old schemas are frozen.** Each version lives in its own file, such as `azInvokeHttpSchemaV1.ts`. When a new version is added, it gets a new file, and the old file never changes again. An upgrade function turns the old shape into the new one, and the current file points at the newest version.
- **Bump the version that owns the changed fields**, even for optional additions. Without an HTTP schema version bump, for example, an older build could silently drop a new `expect` field when saving a collection.
- **Reject the whole file** if its file version, any trigger, or any trigger schema version is unsupported. Never load part of it.

### Changing the schema

1. Add a versioned schema file, such as `azInvokeHttpSchemaV2.ts`, and leave the old schema unchanged.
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
