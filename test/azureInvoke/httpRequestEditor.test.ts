/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { registerOnActionStartHandler, TestUserInput } from '@microsoft/vscode-azext-utils';
import * as assert from 'assert';
import * as vscode from 'vscode';
import { InvocationEditor } from '../../src/webviews/azureInvoke/extension/InvocationEditor';
import { getTestApi } from '../utils/testApiAccess';
import { createInvoke, request, runEditorScript, testServer, useInvokeTestServer } from './azureInvokeTestUtils';

suite('Azure Invoke request editor', () => {
    useInvokeTestServer();

    // ---- Editing and saving requests ----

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
                document.querySelector('#save').click();
                await waitFor(() => document.querySelector('#save').disabled && document.querySelector('#save-status').textContent === 'Saved for this session');
            `);
            assert.deepStrictEqual(invoke.collection.get('line-breaks')?.request.query, [{ name: 'tag', value: 'typed' }, { name: 'renamed', value: 'x' }]);
            assert.deepStrictEqual(invoke.collection.get('line-breaks')?.request.headers, headers);
        } finally {
            editor.panel.dispose();
            invoke.dispose();
        }
    });
});
