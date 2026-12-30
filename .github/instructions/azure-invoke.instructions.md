---
applyTo: "src/azureInvoke/**,src/tree/azureInvoke/**,src/commands/azureInvoke/**,src/webviews/azureInvoke/**,test/azureInvoke/**"
---

# Azure Invoke instructions

Azure Invoke is a framework for testing REST APIs and Azure Functions triggers in VS Code. It currently supports local HTTP requests. A collection holds saved invocations, and later requests can reuse values from earlier responses. Users export a collection to a file to rerun the workflow later.

## Organizing principles

- Keep saved shapes and type guards in `src/azureInvoke/models/` so the extension and browser bundle can share them. Put trigger-specific execution under `src/azureInvoke/triggers/<kind>/`. For example, HTTP URL substitution and transport belong in `triggers/http/`, not in the model or the editor.
- Keep saved definitions in the collection and prerequisite ordering, output reuse, and run status in the chain runner. Commands and editors call into that shared logic so they do not have to implement it separately. The tree only displays state.
- Keep commands, webviews, and the tree in their existing extension folders. Share tab management across triggers. Add a trigger-specific view when its fields or interactions differ.
- HTTP is the only supported trigger today, and the runner still takes HTTP types. Use the first non-HTTP trigger to work out where shared orchestration ends and trigger-specific work begins. Start with explicit dispatch by trigger kind rather than a registry. Do not add placeholder models or folders.

## Components

- **Collection**: `src/azureInvoke/InvocationCollection.ts`. Saved definitions for this VS Code session: name, URL, method, headers, query, body, group, and dependency links. Validates every save as a whole (unique IDs, no cycles, no missing prerequisites) and always returns copies. Knows nothing about HTTP, tabs, or run results. Fires `onDidChange`.
- **Chain runner**: `src/azureInvoke/invocationRunner/ChainInvocationRunner.ts`. Sends a saved invocation, optionally with its prerequisite chain, and records each invocation's latest run status. Owns prerequisite outputs (reused only while their definitions and inputs are unchanged), run reservations (so overlapping runs cannot repeat side effects), and statuses. Reads the collection; never edits it. Fires `onDidChangeStatus`. `RunState.ts`, in the same folder, holds that state for the open collection; clearing the runner swaps in a fresh instance, so a run that finishes late writes only to the discarded one. `InvocationRunStatus.ts` defines the status model, and `InvocationRunOptions.ts` defines the options for `sendRequest`.
- **Invocation runner**: `src/azureInvoke/invocationRunner/InvocationRunner.ts`. One invocation's single in-flight request: send, cancel, and the latest started/result messages. The chain runner keeps one per invocation and shares it with that invocation's editor, so a run shows live in an open tab and Cancel in the tab stops it. Closing a tab cancels only the runs that tab started; closing an unsaved draft's tab also releases its runner, which cancels any run.
- **Shared models**: `src/azureInvoke/models/` holds the saved schema and other models shared with the webview bundle. `collectionSchema.ts` and `azInvokeHttpSchema.ts` export the current collection and HTTP invocation schemas, limits, and types, which they take from versioned files such as `azInvokeHttpSchemaV1.ts`. `azInvokeHttpRunModel.ts` defines HTTP run results and messages, which are never saved. See [Collection file versioning](#collection-file-versioning). `src/webviews/azureInvoke/shared/invocationEditorProtocol.ts` holds the editor's webview messages, configuration, and labels.
- **Trigger execution**: `src/azureInvoke/triggers/http/` contains HTTP-specific execution code. `validateRequestTemplate.ts` checks templates before prerequisites run; `resolveRequestBindings.ts` fills in values at send time. They share placeholder, URL authority, and JSON body rules in `requestTemplateRules.ts`. Preflight and transport use `prepareAzInvokeHttpRequest.ts` to validate the request and assemble its URL and headers. `sendHttpRequest.ts` enforces loopback at send time and handles transport errors. Add sibling folders as new triggers ship.
- **Editor manager**: `src/webviews/azureInvoke/extension/InvocationEditorManager.ts`. The open editor tabs, at most one per invocation. Wires each tab's Save to the collection and Send to the chain runner, and refreshes dependency pickers when the collection changes.
- **Editor**: `src/webviews/azureInvoke/extension/InvocationEditor.ts`. One webview tab. Handles `ready`, `sendRequest`, `abortRequest`, `saveRequest`, `renameRequest` messages. Receives save/send as callbacks; does not import the collection or runners.
- **Tree**: `src/tree/azureInvoke/`. `AzureInvokeTreeDataProvider` only builds root items and refreshes on collection or status changes. `InvocationItem` and `InvocationGroupItem` render themselves.
- **Commands**: `src/commands/azureInvoke/`. `(context, node?)` functions using `ext.invocationCollection`, `ext.chainInvocationRunner`, `ext.invocationEditorManager` (set in `src/extension.ts`). `openCollection.ts` and `saveCollection.ts` also own their file dialogs and confirmations.
- **Collection helpers**: `httpInvocation.ts` validates and copies invocations and plans chains. `planInvocationChain` lists each prerequisite once, before the requests that need it, and always puts the target last; the chain runner relies on that order. `collectionFile.ts` reads and writes collection files using the schemas in `models/`.

## Flow

Send from a tab: editor -> chain runner `sendRequest` -> collection for saved prerequisites -> bindings resolved from earlier outputs -> invocation runner sends -> messages stream to the tab -> status recorded -> tree refreshes.

Opening a collection file: read and validate the file, confirm when there is work to lose, close all editors, clear the chain runner, replace the collection. Run status must not carry over between collections.

## Request bindings

A binding has a variable `name`, a source invocation ID `sourceId`, and a selector `pointer`. It supplies a value for `{{name}}` from the source invocation's result.

Each binding makes its `sourceId` a prerequisite because the request needs that result. `dependsOn` lists prerequisites in run order, with or without bindings. `getRequestDependencies` combines both into one list of unique prerequisite IDs for the chain planner: `dependsOn` first, then binding sources it doesn't list. A prerequisite's own prerequisites still run before it.

The editor's Dependencies tab shows one ordered list of requests. Each request in it holds the variables filled from it. The order users see, including after drag and drop, is the run order. After an edit on this tab, Save and Send write the whole list to `dependsOn` in display order. Until then they keep the loaded `bindings` and `dependsOn` unchanged, because the chain runner treats a result sent with a different definition as out of date. Each variable is saved as a binding, a name plus a selector, and never as the value it resolves to.

Binding names are case-sensitive and use 1 to 64 ASCII letters, digits, underscores, or hyphens. A digit can come first, but a hyphen cannot. For example, `{{2fa-code}}` is valid. These names are local aliases, so they do not have to match the field names in the API response. `guid` is reserved.

The chain runner calls `validateRequestTemplate` for every request it will send before any of them run. Preflight checks for a fixed HTTP(S) authority, known variable names, valid field names, and valid JSON when a JSON body uses placeholders. It prepares the request with stand-in values, so it cannot catch a missing field or an unusable value in a real result. The runner also checks that the targets are loopback, and the HTTP transport enforces that independently.

At send time, `resolveRequestBindings` reads the prerequisite results the chain runner supplies:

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
- Invoke does not send bodies with GET or HEAD. The editor disables the body field without clearing its contents. A send with a nonempty body fails preflight before any prerequisite runs.
- Quote placeholders in JSON. A placeholder that fills an entire JSON string keeps the selected value's type, including objects, arrays, and `null`. A placeholder embedded in a longer string stays text and must select a string, number, or boolean.
- `{{guid}}` generates one UUID per resolved request, shared by every use in that request. For example, a create request can send `{"clientId":"{{guid}}"}` and get back `204 No Content`. A follow-up lookup can bind to `/request/body/clientId` on the create invocation to reuse the UUID it sent. A new `{{guid}}` in the follow-up would generate a different UUID.

For example, if `get-account` returns `{"active":false}`, a dependent request can bind `{"name":"active","sourceId":"get-account","pointer":"/body/active"}`. Its body template `{"active":"{{active}}","label":"active={{active}}"}` resolves to `{"active":false,"label":"active=false"}`.

**Send** reuses current successful prerequisite outputs. **Run chain** reruns the prerequisites. The chain runner owns freshness checks and blocks a dependent request if a prerequisite has no current successful result. The resolver returns a new request and never writes substituted values back into the saved template.

## Rules

- Never put request data (URLs, headers, bodies, keys) in command arguments, tree item IDs, or telemetry. Tree commands pass `InvocationItem`, which holds only ID, name, and status.
- Rely on Azure Tools' built-in telemetry masking; do not set `maskEntireErrorMessage`. Throw fixed, localized messages, replace transport or third-party errors where they are thrown (see `getRequestError` in `sendHttpRequest.ts`), and add any user value that can reach an error to `context.valuesToMask`.
- Only loopback targets (`localhost`, `127.x.x.x`, `[::1]`) can be sent. Reject the whole chain before any prerequisite runs.
- Send through an empty `@azure/core-rest-pipeline` pipeline with `createDefaultHttpClient()`, not `createGenericClient`. Its default policies would send loopback requests, function keys included, through `HTTPS_PROXY`, and would change the user's request (for example, overwrite `Accept-Language` or add `x-ms-client-request-id`). Sent requests must match what the user wrote, with no retries or redirects.
- Validate before storing or sending; return copies, never stored objects.
- Status belongs to the chain runner, definitions to the collection. Do not cache either in the tree or editors.
- The webview bundle (`src/webviews/azureInvoke/views`) is browser code built by `esbuild.mjs`. For shared Azure Invoke code, import only from `../shared` or `src/azureInvoke/models/`. The webview's `tsconfig.json` checks every model, even if the webview does not import it. Keep models browser-safe: no Node or vscode imports and no imports from outside `models/`.
- Use the native Save As dialog to name the file; there is no separate title in the collection format. Export warns about likely literal credentials in recognized headers, query parameters, URL credentials, and named JSON or form fields, including disabled rows. Users can cancel or select **Save Anyway** to write the file unchanged. If nothing is flagged, skip the credential warning and keep normal overwrite protection. The check cannot detect arbitrary secrets. Credential bindings are saved unresolved. Session saves and sends are unchanged.
- `src/azureInvoke` never imports from `tree`, `commands`, `webviews`, or `chat`.
- **Create Invocation...** opens the manual editor directly while only one trigger type is supported. Ask for a trigger type only when the choice changes which editor opens.
- The tree shows ungrouped invocations above folders without changing collection order. Bindings and `dependsOn` still control execution order.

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

- `createInvoke()` / `createInvokeWithEditors()` build isolated instances; dispose them in `finally`.
- `useInvokeTestServer()` runs a local HTTP server for the suite; `testServer` exposes its URL and request counters.
- `runEditorScript` drives a real webview.

Run `npm run build:esbuild`, then `npx vscode-test --grep "Azure Invoke"`.
