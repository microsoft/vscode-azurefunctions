# Azure Invoke tests

| Suite | What it covers |
| --- | --- |
| [Collection](invocationCollection.test.ts) | Loading every saved collection format version and saving it as the current one. Rejects unsupported versions, missing tags, and invalid entries without changing the saved invocations. |
| [Request templates and bindings](requestTemplates.test.ts) | Reading sent JSON, response JSON, headers, and status into request templates. Checks JSON types, URL encoding, one `{{guid}}` per request, and rejection of invalid placeholders, unavailable values, and GET or HEAD bodies. |
| [HTTP transport](sendHttpRequest.test.ts) | Sending method, query, headers, and body to a local server. Checks disabled fields, HTTP errors without retries, no redirects, body size limits, cancellation, timeouts before headers and during body reads, and transport errors that omit secrets. |
