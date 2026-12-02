# Azure Invoke tests

| Suite | What it covers |
| --- | --- |
| [Collection](invocationCollection.test.ts) | Loading every saved collection format version and saving it as the current one. Rejects unsupported versions, missing tags, and invalid entries without changing the saved invocations. |
