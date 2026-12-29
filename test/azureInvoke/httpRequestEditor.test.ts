/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isUserCancelledError, registerOnActionStartHandler, TestUserInput } from '@microsoft/vscode-azext-utils';
import * as assert from 'assert';
import { createServer, type ServerResponse } from 'http';
import { type AddressInfo } from 'net';
import * as vscode from 'vscode';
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

    test('a prerequisite sent from its tab stays current, with or without saved blank rows or a trailing space in its URL', async () => {
        const invoke = await createInvokeWithEditors();
        const [source, target] = accountChain();
        try {
            for (const edits of [{}, { headers: [{ name: '', value: '' }] }, { url: `${source.request.url} ` }]) {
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
