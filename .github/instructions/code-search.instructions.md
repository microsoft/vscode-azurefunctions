---
description: "When to use text search, semantic code intelligence, and structural AST search to find reusable code and avoid duplicate patterns"
applyTo: "**"
---

# Code search and reuse discovery

For features, bug fixes, refactors, and pull request reviews, accuracy and
quality matter more than search speed. Find what already exists before writing
code, and confirm that the code you add doesn't repeat a pattern that has an
owner elsewhere.

## The three search methods

Each method answers a different question; none replaces the others.

| Method | Answers | Strengths | Blind spots |
| ------ | ------- | --------- | ----------- |
| Text search (`grep`/ripgrep) | Where does this word, string, key, or name appear? | Fast; covers every file type, including `package.json`, `package.nls.json`, JSON templates, Markdown, tests, and `node_modules` typings | Misses renamed or aliased imports, re-exports, and equivalent logic under different names; matches comments and strings as false positives |
| Semantic code intelligence (go-to-definition, find-references, go-to-implementation, type hierarchy, call hierarchy) | What is this symbol, what is its real contract, and who uses it? | Resolves imports, aliases, re-exports, overloads, inheritance, and types across files and packages | Needs an exact symbol to start from; doesn't search non-code files; can't find similar logic with a different name |
| Structural AST search (`ast-grep`) | Where is code built with the same shape? | Matches syntax regardless of formatting, variable names, or line breaks; finds copy-pasted or hand-rolled variants of a pattern | Doesn't resolve types or references; TypeScript and JavaScript only for this repository; patterns must be valid code fragments |

## Required workflow for features and bug fixes

Use all three methods before adding new code, and again after writing it.

### 1. Discover candidates with text search

- Search for domain terms from the issue or request, likely helper names,
  setting keys, command IDs, context values, telemetry property names, and
  user-visible strings.
- Search `src/**`, `test/**`, `package.json`, `package.nls.json`, `resources/**`,
  and the shared Azure Tools typings under
  `node_modules/@microsoft/vscode-azext-*`. If those typings don't settle the
  question, check `microsoft/vscode-azuretools`.
- Try synonyms and the opposite operation, for example `create`/`get`/`ensure`,
  `read`/`parse`/`load`, and `delete`/`remove`.
- Record every plausible candidate: existing helpers, base classes, wizard steps,
  client factories, utilities, and tests that cover similar behavior.

### 2. Confirm candidates with semantic code intelligence

- For each candidate, go to its definition and read the actual signature, types,
  error handling, cancellation, telemetry, and side effects. Don't infer a
  contract from its name or one call site.
- Find all references to learn how callers use it, which variations already
  exist, and whether a nearby caller already solves the same problem.
- Use go-to-implementation and type hierarchy for interfaces, abstract classes,
  wizard steps, tree items, and providers so you extend the right base rather
  than adding a sibling.
- If no language-server tool is available, trace each candidate's `import` and
  `export` statements by text search and read the definition file. State that
  references weren't semantically verified.

### 3. Find structural duplicates with `ast-grep`

- Express the code you're about to write as a pattern and search for existing
  code with that shape, even if it uses different names. For example, search for
  the same client factory call, file read and parse sequence, request
  construction, wizard step layout, or error-translation block.
- After writing the change, search for the shape of each new function or block.
  If an equivalent exists, reuse or extend it instead of keeping a parallel copy.
- Run it from the repository root without adding it as a dependency:

  ```sh
  npx --yes --package @ast-grep/cli -- ast-grep run --lang ts --pattern 'createAzureClient($$$)' src
  npx --yes --package @ast-grep/cli -- ast-grep run --lang ts --pattern 'AzExtFsExtra.readJSON($$$)' src
  ```

  `$NAME` matches one node and `$$$` matches any number of nodes. On Windows, if
  `npx` fails, install `@ast-grep/cli` with `--ignore-scripts` into a scratch
  directory outside the repository and run its platform `ast-grep.exe` directly.

### 4. Decide: reuse, extend, or add

- **Reuse** an existing helper when its confirmed contract fits.
- **Extend** an existing helper, step, or base class with a parameter or option
  when it almost fits and the change keeps every existing caller's behavior.
  Check every reference found in step 2 before changing it.
- **Add** new code only when no candidate fits. Place it in the owning domain
  module, not in the feature file, if a second caller is likely.
- Don't copy a block from another file and adjust it. If two places need the same
  logic, share it.
- Don't extract a generic utility for a single caller or for code that only
  looks similar but differs in behavior. The repository rules for real callers
  and clear ownership still apply.
- In the handoff summary, name the existing code you reused or extended, and
  briefly say why any close candidate wasn't used.

## Pull request review

Apply the same three methods to the diff:

- Text search for helpers, constants, settings, and strings that the new code
  duplicates.
- Semantic references to confirm that changed helpers keep every caller's
  behavior and that new code calls the shared implementation, not a copy.
- `ast-grep` on each new function or block to find existing code with the same
  shape. Report a duplicate only when you've confirmed the existing code has the
  same behavior, and name the file and symbol to reuse.

## When less searching is enough

A single method is enough when the question has one answer that method fully
covers:

- Text search alone: locating a known string, setting key, command ID, file, or
  documentation reference, or a change limited to documentation or JSON.
- Semantic code intelligence alone: answering "what does this symbol do" or
  "who calls this" for a known symbol, with no new code being written.
- `ast-grep` alone: a mechanical codemod or audit of one syntax pattern.

Any change that adds or changes TypeScript behavior uses the full workflow.
