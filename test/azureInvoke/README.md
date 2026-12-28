# Azure Invoke tests

| Suite | What it covers |
| --- | --- |
| [Collection and tree](invocationCollection.test.ts) | Grouping, run status, and clearing old results when switching collections. Covers loading every saved format version, rejecting invalid files, one Open Collection at a time, overwrite confirmation, credential warning and override, and export of unresolved credential bindings without a warning. |
| [Request editor](httpRequestEditor.test.ts) | Saving and reopening a real editor, keeping CRLF line endings in saved bodies, keeping line breaks in unedited query and header fields, response formatting, adding, reordering, and removing dependencies and their variables, and saving that order as the run order, and keeping a GET body in the editor without sending it. Verifies that **Send** can reuse a prerequisite result without repeating its POST. |
| [Request templates and bindings](requestTemplates.test.ts) | Reading sent JSON, response JSON, headers, and status into request templates. Checks JSON types, URL encoding, one `{{guid}}` per request, and rejection of invalid placeholders, unavailable values, and GET or HEAD bodies. |
| [HTTP transport](sendHttpRequest.test.ts) | Sending method, query, headers, and body to a local server. Checks disabled fields, HTTP errors without retries, no redirects, body size limits, cancellation, timeouts before headers and during body reads, and transport errors that omit secrets. |
| [Request chains](requestChains.test.ts) | Running shared prerequisites once and in order, rejecting invalid graphs, and blocking dependent requests when prerequisites fail or their results are stale. Covers cancellation, overlapping runs, warning icons, and rejection of non-loopback targets before anything is sent. |
