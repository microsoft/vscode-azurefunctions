/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isUserCancelledError, registerOnActionStartHandler, TestUserInput } from '@microsoft/vscode-azext-utils';
import * as assert from 'assert';
import { createServer, type ServerResponse } from 'http';
import { type AddressInfo } from 'net';
import * as vscode from 'vscode';
import { parseInvocationCollection, serializeInvocationCollection } from '../../src/azureInvoke/collectionFile';
import { planInvocationChain } from '../../src/azureInvoke/httpInvocation';
import { InvocationRunState } from '../../src/azureInvoke/invocationRunner/InvocationRunStatus';
import { InvocationEditor } from '../../src/webviews/azureInvoke/extension/InvocationEditor';
import { formatResponseBody, splitIntoBlocks } from '../../src/webviews/azureInvoke/views/formatResponseBody';
import { getTestApi } from '../utils/testApiAccess';
import { accountChain, compactResponseJson, createInvoke, createInvokeWithEditors, formattedResponseJson, request, runEditorScript, testServer, useInvokeTestServer } from './azureInvokeTestUtils';
import { invokeErrorPatterns } from './invokeTestExpectations';

suite('Azure Invoke request editor', () => {
    useInvokeTestServer();

    // ---- Editing and saving requests ----

    test('rejects sending a saved GET body without clearing it', async () => {
        const invoke = await createInvokeWithEditors();
        const saved = { id: 'get-body', name: 'GET with body', request: request({ method: 'GET', body: 'saved payload' }) };
        invoke.collection.save(saved);
        const before = testServer.receivedRequests;
        try {
            const editor = invoke.editorManager.open(saved, true);
            await runEditorScript(editor, `
                const body = document.querySelector('#body');
                if (!body.disabled || body.value !== 'saved payload') throw new Error('The saved GET body should be visible but disabled.');
                document.querySelector('#send').click();
                await waitFor(() => !document.querySelector('#error').hidden);
                if (!${invokeErrorPatterns.bodyOnGetOrHead}.test(document.querySelector('#error').textContent)) {
                    throw new Error('The editor did not explain why sending failed.');
                }
                if (body.value !== 'saved payload') throw new Error('Sending cleared the saved body.');
            `);
            assert.strictEqual(testServer.receivedRequests, before);
            assert.deepStrictEqual(invoke.collection.get(saved.id), saved);
        } finally {
            invoke.dispose();
        }
    });

    test('renames, saves, closes, and reopens a real request editor with its saved fields', async () => {
        const extensionContext = (await getTestApi()).extensionVariables.getContext();
        assert.ok(extensionContext);
        const invoke = createInvoke();
        const draft = { ...invoke.collection.createDraft(), group: 'Customers' };
        const name = "Customer's </script><img src=x>";
        const ui = new TestUserInput(vscode);
        const handler = registerOnActionStartHandler(context => {
            if (context.callbackId === 'azureFunctions.azureInvoke.rename') {
                context.ui = ui;
            }
        });
        const editors: InvocationEditor[] = [];
        try {
            const editor = new InvocationEditor(extensionContext, draft, false, saved => invoke.collection.save(saved));
            editors.push(editor);
            await ui.runWithInputs([name], () => runEditorScript(editor, `
                document.querySelector('#rename').click();
                await waitFor(() => document.querySelector('#invocation-name').textContent === decodeURIComponent('${encodeURIComponent(name).replace(/'/g, '%27')}'));
                document.querySelector('#url').value = '${testServer.baseUrl}/echo';
                document.querySelector('#body').value = 'saved body for a future POST';
                document.querySelector('#query-rows input').value = 'tag';
                document.querySelectorAll('#query-rows input')[1].value = 'saved query';
                document.querySelector('#header-rows input').value = 'x-functions-key';
                document.querySelectorAll('#header-rows input')[1].value = 'example-key';
                document.querySelector('#add-query').click();
                document.querySelector('#add-header').click();
                document.querySelector('#request-form').dispatchEvent(new Event('input', { bubbles: true }));
                document.querySelector('#save').click();
                await waitFor(() => document.querySelector('#save').disabled && document.querySelector('#save-status').textContent === 'Saved for this session');
                document.querySelector('#url').value = '${testServer.baseUrl}/unsaved';
                document.querySelector('#url').dispatchEvent(new Event('input', { bubbles: true }));
                if (document.querySelector('#save').disabled) throw new Error('Editing did not enable Save.');
            `));
            assert.strictEqual(editor.panel.title, name);
            editor.panel.dispose();
            const saved = invoke.collection.get(draft.id);
            assert.ok(saved);
            assert.strictEqual(saved.name, name);
            assert.strictEqual(saved.group, 'Customers');
            assert.strictEqual(saved.request.url, `${testServer.baseUrl}/echo`);
            assert.strictEqual(saved.request.body, 'saved body for a future POST');
            assert.deepStrictEqual(saved.request.query, [{ name: 'tag', value: 'saved query' }]);
            assert.deepStrictEqual(saved.request.headers, [{ name: 'x-functions-key', value: 'example-key' }]);

            const reopened = new InvocationEditor(extensionContext, saved, true, updated => invoke.collection.save(updated));
            editors.push(reopened);
            await runEditorScript(reopened, `
                if (document.querySelector('#invocation-name').textContent !== decodeURIComponent('${encodeURIComponent(name).replace(/'/g, '%27')}')) throw new Error('Saved name was not restored.');
                if (document.querySelector('#invocation-name img')) throw new Error('Name was interpreted as HTML.');
                if (document.querySelector('#url').value !== '${testServer.baseUrl}/echo') throw new Error('Saved URL was not restored.');
                if (document.querySelector('#body').value !== 'saved body for a future POST' || !document.querySelector('#body').disabled) throw new Error('Disabled request body was not retained.');
                if (document.querySelectorAll('#query-rows input')[1].value !== 'saved query') throw new Error('Query parameters were not restored.');
                if (document.querySelectorAll('#header-rows input')[1].value !== 'example-key') throw new Error('Headers were not restored.');
                if (!document.querySelector('#save').disabled) throw new Error('Unchanged saved request was marked dirty.');
                const method = document.querySelector('#method');
                method.value = 'POST';
                method.dispatchEvent(new Event('change', { bubbles: true }));
                document.querySelector('#send').click();
                await waitFor(() => !document.querySelector('#response-body').hidden);
                if (JSON.parse(document.querySelector('#response-body').textContent).body !== 'saved body for a future POST') throw new Error('POST did not send the retained body.');
            `);
        } finally {
            editors.forEach(editor => editor.panel.dispose());
            handler.dispose();
            invoke.dispose();
        }
    });

    test('keeps CRLF line endings in a saved multipart body', async () => {
        const extensionContext = (await getTestApi()).extensionVariables.getContext();
        assert.ok(extensionContext);
        const invoke = createInvoke();
        const multipartBody = '--boundary\r\nContent-Disposition: form-data; name="field"\r\n\r\nvalue\r\n--boundary--\r\n';
        const saved = {
            id: 'multipart', name: 'Upload',
            request: request({ method: 'POST', headers: [{ name: 'Content-Type', value: 'multipart/form-data; boundary=boundary' }], body: multipartBody }),
        };
        invoke.collection.save(saved);
        const editor = new InvocationEditor(extensionContext, saved, true, updated => invoke.collection.save(updated));
        try {
            // An unrelated edit saves the body exactly as opened.
            await runEditorScript(editor, `
                document.querySelector('#url').value = '${testServer.baseUrl}/upload';
                document.querySelector('#url').dispatchEvent(new Event('input', { bubbles: true }));
                document.querySelector('#save').click();
                await waitFor(() => document.querySelector('#save').disabled && document.querySelector('#save-status').textContent === 'Saved for this session');
            `);
            assert.strictEqual(invoke.collection.get('multipart')?.request.url, `${testServer.baseUrl}/upload`);
            assert.strictEqual(invoke.collection.get('multipart')?.request.body, multipartBody);

            // Editing the body keeps its CRLF line endings.
            await runEditorScript(editor, `
                const body = document.querySelector('#body');
                body.value = body.value.replace('value', 'edited');
                body.dispatchEvent(new Event('input', { bubbles: true }));
                document.querySelector('#save').click();
                await waitFor(() => document.querySelector('#save').disabled && document.querySelector('#save-status').textContent === 'Saved for this session');
            `);
            assert.strictEqual(invoke.collection.get('multipart')?.request.body, multipartBody.replace('value', 'edited'));
        } finally {
            editor.panel.dispose();
            invoke.dispose();
        }
    });

    test('keeps line breaks in query and header rows until that field is edited', async () => {
        const extensionContext = (await getTestApi()).extensionVariables.getContext();
        assert.ok(extensionContext);
        const invoke = createInvoke();
        const query = [{ name: 'tag', value: 'first\nsecond' }, { name: 'multi\r\nline', value: 'x' }];
        const headers = [{ name: 'x-note', value: 'one\r\ntwo' }];
        const saved = { id: 'line-breaks', name: 'Line breaks', request: request({ query, headers }) };
        invoke.collection.save(saved);
        const editor = new InvocationEditor(extensionContext, saved, true, updated => invoke.collection.save(updated));
        try {
            // Editing only the URL saves every row exactly as loaded.
            await runEditorScript(editor, `
                document.querySelector('#url').value = '${testServer.baseUrl}/edited';
                document.querySelector('#url').dispatchEvent(new Event('input', { bubbles: true }));
                document.querySelector('#save').click();
                await waitFor(() => document.querySelector('#save').disabled && document.querySelector('#save-status').textContent === 'Saved for this session');
            `);
            assert.strictEqual(invoke.collection.get('line-breaks')?.request.url, `${testServer.baseUrl}/edited`);
            assert.deepStrictEqual(invoke.collection.get('line-breaks')?.request.query, query);
            assert.deepStrictEqual(invoke.collection.get('line-breaks')?.request.headers, headers);

            // An edited field saves what was typed, while the other fields in the row keep their originals.
            await runEditorScript(editor, `
                const [, firstValue, , secondName] = document.querySelectorAll('#query-rows input');
                firstValue.value = 'typed';
                secondName.value = 'renamed';
                firstValue.dispatchEvent(new Event('input', { bubbles: true }));
                secondName.dispatchEvent(new Event('input', { bubbles: true }));
                document.querySelector('#save').click();
                await waitFor(() => document.querySelector('#save').disabled && document.querySelector('#save-status').textContent === 'Saved for this session');
            `);
            assert.deepStrictEqual(invoke.collection.get('line-breaks')?.request.query, [{ name: 'tag', value: 'typed' }, { name: 'renamed', value: 'x' }]);
            assert.deepStrictEqual(invoke.collection.get('line-breaks')?.request.headers, headers);

            // Clearing a field and retyping the text it showed saves that text, without the hidden line break.
            await runEditorScript(editor, `
                const headerValue = document.querySelectorAll('#header-rows input')[1];
                for (const text of ['', headerValue.value]) {
                    headerValue.value = text;
                    headerValue.dispatchEvent(new Event('input', { bubbles: true }));
                }
                document.querySelector('#save').click();
                await waitFor(() => document.querySelector('#save').disabled && document.querySelector('#save-status').textContent === 'Saved for this session');
            `);
            assert.deepStrictEqual(invoke.collection.get('line-breaks')?.request.headers, [{ name: 'x-note', value: 'onetwo' }]);
        } finally {
            editor.panel.dispose();
            invoke.dispose();
        }
    });

    test('editing a disabled row keeps it disabled', async () => {
        const invoke = await createInvokeWithEditors();
        const saved = { id: 'disabled-row', name: 'Disabled row', request: request({ query: [{ name: 'debug', value: 'old', enabled: false }] }) };
        invoke.collection.save(saved);
        try {
            await runEditorScript(invoke.editorManager.open(saved, true), `
                const [, value, enabled] = document.querySelectorAll('#query-rows input');
                value.value = 'new';
                value.dispatchEvent(new Event('input', { bubbles: true }));
                if (enabled.checked) throw new Error('Editing the value turned the row on.');
                document.querySelector('#save').click();
                await waitFor(() => document.querySelector('#save').disabled && document.querySelector('#save-status').textContent === 'Saved for this session');
            `);
            assert.deepStrictEqual(invoke.collection.get(saved.id)?.request.query, [{ name: 'debug', value: 'new', enabled: false }]);
        } finally {
            invoke.dispose();
        }
    });

    test('a prerequisite sent from its tab stays current, with or without saved blank rows or spaces around its URL', async () => {
        const invoke = await createInvokeWithEditors();
        const [source, target] = accountChain();
        try {
            for (const edits of [{}, { headers: [{ name: '', value: '' }] }, { url: ` ${source.request.url} ` }]) {
                const prerequisite = { ...source, request: { ...source.request, ...edits } };
                invoke.collection.saveMany([prerequisite, target]);
                // Start without the last pass's response, which the tab would show before the new one arrives.
                invoke.chainRunner.clear();
                const editor = invoke.editorManager.open(prerequisite, true);
                await runEditorScript(editor, `
                    document.querySelector('#send').click();
                    await waitFor(() => !document.querySelector('#response-body').hidden);
                `);
                assert.strictEqual((await invoke.chainRunner.sendRequest(target, { saved: true })).status, 200);
                editor.panel.dispose();
            }
        } finally {
            invoke.dispose();
        }
    });

    test('a dependent request sent from its tab stays current when its saved dependencies are not in the shape the tab writes', async () => {
        const invoke = await createInvokeWithEditors();
        const [source, middle] = accountChain();
        const other = { id: 'other', name: 'Other', request: request() };
        const target = { id: 'target', name: 'Target', request: request({ dependsOn: [middle.id] }) };
        const accountId = { name: 'accountId', sourceId: source.id, pointer: '/body/id' };
        try {
            for (const dependencies of [
                { bindings: [accountId] },
                // The tab groups variables by request, so it lists `active` before `otherStatus`.
                {
                    bindings: [accountId, { name: 'otherStatus', sourceId: other.id, pointer: '/status' }, { name: 'active', sourceId: source.id, pointer: '/body/active' }],
                    dependsOn: [source.id, other.id],
                },
            ]) {
                const saved = { ...middle, request: { ...middle.request, ...dependencies } };
                invoke.collection.saveMany([source, other, saved, target]);
                invoke.chainRunner.clear();
                await invoke.chainRunner.sendRequest(source, { saved: true });
                await invoke.chainRunner.sendRequest(other, { saved: true });
                const editor = invoke.editorManager.open(saved, true);
                await runEditorScript(editor, `
                    document.querySelector('#send').click();
                    await waitFor(() => !document.querySelector('#response-body').hidden);
                    if (document.querySelector('#save-status').textContent !== 'Saved for this session') throw new Error('Sending marked the request as unsaved.');
                `);
                assert.strictEqual((await invoke.chainRunner.sendRequest(target, { saved: true })).status, 200);
                editor.panel.dispose();
            }
        } finally {
            invoke.dispose();
        }
    });

    test('saved dependencies keep their shape until they are edited, then save in display order', async () => {
        const invoke = await createInvokeWithEditors();
        const sources = ['first', 'second'].map(id => ({ id, name: id, request: request() }));
        const bindings = [
            { name: 'a', sourceId: 'first', pointer: '/body/a' },
            { name: 'b', sourceId: 'second', pointer: '/body/b' },
            { name: 'c', sourceId: 'first', pointer: '/body/c' },
        ];
        const saved = { id: 'linked', name: 'Linked', request: request({ bindings }) };
        invoke.collection.saveMany([...sources, saved]);
        const editor = invoke.editorManager.open(saved, true);
        try {
            // Each pass makes one edit, saves, and checks the saved dependencies.
            for (const { edit, expected } of [
                { edit: `document.querySelector('#body').dispatchEvent(new Event('input', { bubbles: true }));`, expected: { bindings, dependsOn: undefined } },
                {
                    edit: `document.querySelectorAll('.grip')[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));`,
                    expected: { bindings: [bindings[1], bindings[0], bindings[2]], dependsOn: ['second', 'first'] },
                },
            ]) {
                await runEditorScript(editor, `
                    ${edit}
                    document.querySelector('#save').click();
                    await waitFor(() => document.querySelector('#save').disabled && document.querySelector('#save-status').textContent === 'Saved for this session');
                `);
                const request = invoke.collection.get(saved.id)?.request;
                assert.deepStrictEqual({ bindings: request?.bindings, dependsOn: request?.dependsOn }, expected);
            }
        } finally {
            invoke.dispose();
        }
    });

    test('a saved URL keeps its trailing space until the URL is edited', async () => {
        const invoke = await createInvokeWithEditors();
        const url = `${testServer.baseUrl}/spaced`;
        const saved = { id: 'spaced-url', name: 'Spaced URL', request: request({ url: `${url} ` }) };
        invoke.collection.save(saved);
        try {
            const editor = invoke.editorManager.open(saved, true);
            // Each pass edits one field, saves, and checks the saved URL.
            for (const [field, expected] of [['#body', `${url} `], ['#url', url]]) {
                await runEditorScript(editor, `
                    document.querySelector('${field}').dispatchEvent(new Event('input', { bubbles: true }));
                    document.querySelector('#save').click();
                    await waitFor(() => document.querySelector('#save').disabled && document.querySelector('#save-status').textContent === 'Saved for this session');
                `);
                assert.strictEqual(invoke.collection.get('spaced-url')?.request.url, expected);
            }
        } finally {
            invoke.dispose();
        }
    });

    test('Enter sends from the URL field only', async () => {
        const invoke = await createInvokeWithEditors();
        const saved = { id: 'enter', name: 'Enter', request: request({ query: [{ name: 'debug', value: '1' }] }) };
        invoke.collection.save(saved);
        try {
            await runEditorScript(invoke.editorManager.open(saved, true), `
                // Browsers press a form's default button on Enter in any of its fields. Script key events don't
                // trigger that, so check that the form has no default button.
                if (document.querySelector('#request-form button:default')) throw new Error('Enter in any field would send');

                const pressEnter = selector => document.querySelector(selector).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
                pressEnter('#query-rows input');
                if (document.querySelector('#send').disabled) throw new Error('Enter in a query field sent the request');

                // An invalid URL is reported instead of sent.
                const url = document.querySelector('#url');
                const validUrl = url.value;
                url.value = '';
                pressEnter('#url');
                if (document.querySelector('#send').disabled) throw new Error('An empty URL was sent');

                url.value = validUrl;
                pressEnter('#url');
                await waitFor(() => !document.querySelector('#response-body').hidden);
            `);
        } finally {
            invoke.dispose();
        }
    });

    // ---- Closing tabs ----

    test('closing a tab cancels the run it started, but not a run started elsewhere', async () => {
        const invoke = await createInvokeWithEditors();
        const [, target] = accountChain();
        // The prerequisite waits for the test to answer, so its tab can close mid-request.
        const held = createServer((_, response) => heldResponses.push(response));
        const heldResponses: ServerResponse[] = [];
        await new Promise<void>(resolve => held.listen(0, '127.0.0.1', resolve));
        const source = { id: 'create-account', name: 'Held', request: request({ url: `http://127.0.0.1:${(held.address() as AddressInfo).port}/` }) };
        invoke.collection.saveMany([source, target]);
        const nextHeldRequest = () => new Promise<void>(resolve => held.once('request', () => resolve()));
        try {
            // A chain started elsewhere finishes after its prerequisite's tab closes.
            const prerequisiteEditor = invoke.editorManager.open(source, true);
            let arrived = nextHeldRequest();
            const chain = invoke.chainRunner.sendRequest(target, { saved: true, runDependencies: true });
            await arrived;
            prerequisiteEditor.panel.dispose();
            heldResponses[0].end('{"id":"held"}');
            assert.strictEqual((await chain).status, 200);

            // A Send started from a tab is cancelled when that tab closes.
            const senderEditor = invoke.editorManager.open(source, true);
            arrived = nextHeldRequest();
            const cancelled = new Promise<void>(resolve => invoke.chainRunner.onDidChangeStatus(() => {
                if (invoke.chainRunner.getStatus(source.id)?.state === InvocationRunState.Cancelled) {
                    resolve();
                }
            }));
            await runEditorScript(senderEditor, `document.querySelector('#send').click();`);
            await arrived;
            senderEditor.panel.dispose();
            await cancelled;
        } finally {
            invoke.dispose();
            held.closeAllConnections();
            await new Promise(resolve => held.close(resolve));
        }
    });

    test('closing an unsaved draft frees its run state and cancels its run, but a saved request keeps its result', async () => {
        const invoke = await createInvokeWithEditors();
        const saved = { id: 'kept-saved', name: 'Kept saved', request: request() };
        const draft = { ...invoke.collection.createDraft(), request: request({ url: `${testServer.baseUrl}/slow` }) };
        invoke.collection.save(saved);
        try {
            const savedEditor = invoke.editorManager.open(saved, true);
            await invoke.chainRunner.sendRequest(saved, { saved: true });
            const draftEditor = invoke.editorManager.open(draft, false);
            const started = new Promise<void>(resolve => testServer.server.once('request', () => resolve()));
            const run = invoke.chainRunner.sendRequest(draft);
            await started;

            draftEditor.panel.dispose();
            await assert.rejects(run, isUserCancelledError);
            assert.strictEqual(invoke.chainRunner.getStatus(draft.id), undefined);

            savedEditor.panel.dispose();
            assert.strictEqual(invoke.chainRunner.getStatus(saved.id)?.state, InvocationRunState.Succeeded, 'Closing a saved request cleared its status.');
        } finally {
            invoke.dispose();
        }
    });

    // ---- Response display ----

    test('response formatting preserves non-JSON bodies, malformed JSON, primitives, and original JSON tokens', () => {
        assert.strictEqual(formatResponseBody(compactResponseJson), formattedResponseJson);
        for (const body of ['', '  plain text\nunchanged  ', '<html>Not JSON</html>', '{"incomplete":', '{"trailing":true,}', '/* comment */ {"value":1}', 'null', 'true', '42', '[]', '{}', '"literal\\nvalue"']) {
            assert.strictEqual(formatResponseBody(body), body);
        }
        assert.strictEqual(formatResponseBody('{"escaped":"\\u0061\\n\\\"","duplicate":1,"duplicate":2}'),
            '{\n  "escaped": "\\u0061\\n\\\"",\n  "duplicate": 1,\n  "duplicate": 2\n}');
    });

    test('response formatting stays fast for long lists and leaves a body unchanged when indenting would make it huge', () => {
        const nested = (depth: number) => `${'['.repeat(depth)}1${']'.repeat(depth)}`;
        assert.strictEqual(formatResponseBody(nested(2)), '[\n  [\n    1\n  ]\n]');
        assert.strictEqual(formatResponseBody('{ "empty": { }, "text": "a, b: [\\"c\\"] \\\\" }'), '{\n  "empty": {},\n  "text": "a, b: [\\"c\\"] \\\\"\n}');

        const items = Array.from({ length: 10000 }, (_, id) => ({ id, name: `user ${id}`, tags: ['a', 'b'] }));
        const started = Date.now();
        assert.strictEqual(formatResponseBody(JSON.stringify(items)), JSON.stringify(items, undefined, 2));
        for (const depth of [3000, 1000000]) {
            const body = nested(depth);
            assert.ok(formatResponseBody(body) === body, `A body nested ${depth} levels deep was indented.`);
        }
        // Formatting that isn't linear takes minutes on these bodies.
        assert.ok(Date.now() - started < 5000, 'Formatting was too slow.');
    });

    test('a long response is split into blocks of whole lines without changing its text', () => {
        for (const text of ['', 'one line', 'a\r\nb\r\n', '\n'.repeat(1200), Array.from({ length: 1200 }, (_, line) => `line ${line}`).join('\n')]) {
            const blocks = splitIntoBlocks(text);
            assert.strictEqual(blocks.join(''), text);
            assert.ok(blocks.slice(0, -1).every(block => block.endsWith('\n')), 'A line was split across blocks.');
            assert.ok(blocks.every(block => block.split('\n').length <= 501), 'A block is too long to display quickly.');
        }
    });

    test('JSON responses are indented in the request editor without changing values', async () => {
        const context = (await getTestApi()).extensionVariables.getContext();
        assert.ok(context);
        const invoke = createInvoke();
        const invocation = { ...invoke.collection.createDraft(), request: request({ url: `${testServer.baseUrl}/format-json` }) };
        const editor = new InvocationEditor(context, invocation, false, saved => invoke.collection.save(saved));
        try {
            await runEditorScript(editor, `
                document.querySelector('#send').click();
                await waitFor(() => !document.querySelector('#response-body').hidden);
                if (document.querySelector('#response-body').textContent !== ${JSON.stringify(formattedResponseJson)}) throw new Error('The request editor did not indent JSON while preserving its original values.');
                if (document.querySelector('#response-body img')) throw new Error('The response was interpreted as HTML.');
            `);
            invoke.collection.save(invocation);
        } finally {
            editor.panel.dispose();
            invoke.dispose();
        }
    });

    // ---- Authoring and running dependencies ----

    test('Dependencies add requests by name or ID, keeps their order as the run order, and saves values under each request', async () => {
        const invoke = await createInvokeWithEditors();
        const sources = Array.from({ length: 30 }, (_, index) => ({ id: `source-${index}`, name: `Create resource ${index}`, request: request() }));
        invoke.collection.saveMany(sources);
        const target = { id: 'search-target', name: 'Search dependencies', request: request() };
        const editor = invoke.editorManager.open(target, false);
        try {
            await runEditorScript(editor, `
                document.querySelector('#dependencies-tab').click();
                const section = document.querySelector('.response-bindings');
                const picker = section.querySelector('.request-picker input');
                const groups = () => [...section.querySelectorAll('.dependency-group')].map(group => group.dataset.sourceId).join();
                const search = text => {
                    picker.focus();
                    picker.value = text;
                    picker.dispatchEvent(new Event('input', { bubbles: true }));
                };
                const key = (element, name) => element.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }));
                const type = (input, text) => {
                    input.value = text;
                    input.dispatchEvent(new Event('input', { bubbles: true }));
                };
                if (groups()) throw new Error('Available requests were all listed.');

                search('RESOURCE 29');
                if (section.querySelectorAll('.request-options [role="option"]').length !== 1) throw new Error('Case-insensitive filtering failed.');
                key(picker, 'ArrowDown');
                if (!picker.getAttribute('aria-activedescendant')) throw new Error('Keyboard navigation is not accessible.');
                key(picker, 'Enter');
                if (groups() !== 'source-29' || picker.value) throw new Error('The chosen request was not added.');
                section.querySelector('.dependency-header .remove').click();
                if (groups()) throw new Error('Removed request is still listed.');

                search('does not exist');
                if (section.querySelector('.request-picker-empty').hidden) throw new Error('Empty search gives no feedback.');
                key(picker, 'Enter');
                search('source-7');
                const options = section.querySelectorAll('[role="option"]');
                if (options.length !== 1 || options[0].dataset.sourceId !== 'source-7') throw new Error('ID search found the wrong request.');
                key(picker, 'Enter');
                search('source-3');
                key(picker, 'Escape');
                if (picker.getAttribute('aria-expanded') !== 'false' || picker.value) throw new Error('Escape did not close and clear the picker.');
                search('source-3');
                key(picker, 'Enter');
                search('source-');
                if ([...section.querySelectorAll('[role="option"]')].some(option => ['source-3', 'source-7'].includes(option.dataset.sourceId))) throw new Error('Listed requests can be added twice.');
                key(picker, 'Escape');
                if (groups() !== 'source-7,source-3') throw new Error('Requests are not listed in the order they were added.');

                const [seven, three] = section.querySelectorAll('.dependency-group');
                if (seven.querySelector('.dependency-header span').textContent !== 'Create resource 7') throw new Error('Request name is missing.');
                seven.querySelector('.add-variable').click();
                const row = seven.querySelector('.binding-row');
                const [name, pointer] = row.querySelectorAll('input');
                if (name.value || pointer.value || pointer.placeholder !== '/body/id') throw new Error('A new value should start empty, with an example.');
                type(name, 'accountId');
                type(pointer, '/body/id');
                // Removing a request's last value keeps the request, so it still runs first.
                three.querySelector('.add-variable').click();
                three.querySelector('.binding-row .remove').click();
                if (groups() !== 'source-7,source-3' || three.querySelector('.binding-row')) throw new Error('Removing the last value removed the request.');

                key(three.querySelector('.grip'), 'ArrowUp');
                if (groups() !== 'source-3,source-7') throw new Error('Arrow keys did not reorder.');
                three.querySelector('.grip').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
                if (!three.draggable) throw new Error('The grip does not start a drag.');
                three.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: new DataTransfer() }));
                // Drop on the bottom edge: it is below the midpoint even when a background webview has no layout (all bounds 0).
                const below = seven.getBoundingClientRect();
                seven.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, clientY: below.bottom }));
                three.dispatchEvent(new DragEvent('dragend', { bubbles: true }));
                if (groups() !== 'source-7,source-3' || three.draggable) throw new Error('Dragging did not reorder.');
                if (document.documentElement.scrollWidth > window.innerWidth) throw new Error('Dependencies overflow the page.');
                document.querySelector('#save').click();
                await waitFor(() => document.querySelector('#save').disabled);
            `);
            const saved = invoke.collection.get(target.id);
            assert.ok(saved);
            assert.deepStrictEqual(saved.request.bindings, [{ name: 'accountId', sourceId: 'source-7', pointer: '/body/id' }]);
            assert.deepStrictEqual(saved.request.dependsOn, ['source-7', 'source-3']);
            assert.deepStrictEqual(planInvocationChain(saved, id => invoke.collection.get(id)).map(invocation => invocation.id), ['source-7', 'source-3', target.id]);
            editor.panel.dispose();
            invoke.collection.save({ ...sources[7], name: 'Renamed source' });
            await runEditorScript(invoke.editorManager.open(saved, true), `
                await waitFor(() => document.querySelector('.dependency-header span').textContent === 'Renamed source');
                const groups = [...document.querySelectorAll('.dependency-group')];
                if (groups.map(group => group.dataset.sourceId).join() !== 'source-7,source-3') throw new Error('Reopening changed the order.');
                if ([...groups[0].querySelectorAll('.binding-row input')].map(input => input.value).join() !== 'accountId,/body/id') throw new Error('Reopening lost the value.');
                if (groups[1].querySelector('.binding-row')) throw new Error('Reopening added a value.');
            `);
        } finally {
            invoke.dispose();
        }
    });

    test('users can author response links, run a chain, and reuse its output without repeating POST', async () => {
        const invoke = await createInvokeWithEditors();
        const [source, target] = accountChain();
        invoke.collection.save(source);
        const editor = invoke.editorManager.open({ ...target, request: { ...target.request, bindings: undefined } }, false);
        const before = testServer.receivedRequests;
        const accounts = testServer.accountBodies.length;
        try {
            await runEditorScript(editor, `
                document.querySelector('#dependencies-tab').click();
                if (document.querySelector('.dependency-group')) throw new Error('Every available request is listed to run first.');
                const picker = document.querySelector('.request-picker input');
                picker.focus();
                picker.value = 'create acc';
                picker.dispatchEvent(new Event('input', { bubbles: true }));
                document.querySelector('[role="option"]').click();
                document.querySelector('.add-variable').click();
                for (const [input, value] of [...document.querySelectorAll('.binding-row input')].map((input, index) => [input, ['accountId', '/body/id'][index]])) {
                    input.value = value;
                    input.dispatchEvent(new Event('input', { bubbles: true }));
                }
                if (document.querySelector('#run-chain').hidden) throw new Error('Run chain is unavailable.');
                document.querySelector('#save').click();
                await waitFor(() => document.querySelector('#save').disabled);
                // Send cannot run until a successful prerequisite result exists.
                document.querySelector('#send').click();
                await waitFor(() => !document.querySelector('#error').hidden);
                if (!${invokeErrorPatterns.noSuccessfulPrerequisite}.test(document.querySelector('#error').textContent)) throw new Error('Missing prerequisites were not explained.');

                document.querySelector('#run-chain').click();
                await waitFor(() => !document.querySelector('#response-body').hidden);
                const chainResponse = JSON.parse(document.querySelector('#response-body').textContent);
                if (!chainResponse.id.startsWith('account/') || !chainResponse.id.endsWith(' ?#')) throw new Error('The response ID was not encoded into the URL correctly.');
                if (!document.querySelector('#url').value.includes('{{accountId}}')) throw new Error('The variable was replaced in the saved definition.');
                document.querySelector('#send').click();
                await waitFor(() => !document.querySelector('#response-body').hidden);
                if (JSON.parse(document.querySelector('#response-body').textContent).id !== chainResponse.id) throw new Error('Send did not reuse the prior result.');
            `);
            // The chain sends create and lookup; the final Send repeats only lookup.
            assert.strictEqual(testServer.receivedRequests, before + 3);
            assert.strictEqual(testServer.accountBodies.length, accounts + 1);
            assert.deepStrictEqual(invoke.collection.get(target.id)?.request.bindings, target.request.bindings);
            const content = serializeInvocationCollection(invoke.collection.list());
            assert.ok(!content.includes(`account/${testServer.accountNumber} ?#`));
            assert.deepStrictEqual(parseInvocationCollection(content), invoke.collection.list());
            assert.strictEqual(invoke.editorManager.size, 1);
        } finally {
            invoke.dispose();
        }
    });

    test('an open prerequisite tab drops its previous response when it fails without starting', async () => {
        const invoke = await createInvokeWithEditors();
        const [source, target] = accountChain();
        invoke.collection.saveMany([source, target]);

        // Once the tab shows a response, make the prerequisite fail preflight in a chain.
        const runner = invoke.chainRunner.getInvocationRunner(source.id);
        const chainBlocked = new Promise<void>((resolve, reject) => {
            const subscription = runner.onDidChange(message => {
                if (message.command === 'response') {
                    subscription.dispose();
                    // Wait for the send to finish so the prerequisite isn't busy.
                    setTimeout(() => {
                        invoke.collection.save({ ...source, request: { ...source.request, url: 'http://{{guid}}/accounts' } });
                        invoke.chainRunner.sendRequest(target, { saved: true, runDependencies: true }).then(
                            () => reject(new Error('The chain ran with a failed prerequisite.')),
                            () => resolve());
                    });
                }
            });
        });
        try {
            const editor = invoke.editorManager.open(source, true);
            await runEditorScript(editor, `
                document.querySelector('#send').click();
                await waitFor(() => !document.querySelector('#error').hidden);
                if (!${invokeErrorPatterns.variableInUrlHost}.test(document.querySelector('#error').textContent)) throw new Error('The tab did not show the preflight error.');
                if (!document.querySelector('#response-body').hidden || !document.querySelector('#response-headers').hidden) throw new Error('The tab kept the previous response.');
                if (!document.querySelector('#saved-invocation-hint').hidden) throw new Error('The tab kept the previous saved-invocation hint.');
            `);
            await chainBlocked;
        } finally {
            invoke.dispose();
        }
    });
});
