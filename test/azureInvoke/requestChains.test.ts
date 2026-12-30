/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isUserCancelledError } from '@microsoft/vscode-azext-utils';
import { McpTool } from '@microsoft/vscode-inproc-mcp/mcp';
import * as assert from 'assert';
import { createServer, type IncomingMessage } from 'http';
import { type AddressInfo } from 'net';
import * as os from 'os';
import * as vscode from 'vscode';
import * as z from 'zod/mini';
import { parseInvocationCollection, serializeInvocationCollection } from '../../src/azureInvoke/collectionFile';
import { planInvocationChain } from '../../src/azureInvoke/httpInvocation';
import { InvocationRunState } from '../../src/azureInvoke/invocationRunner/InvocationRunStatus';
import { type RunState } from '../../src/azureInvoke/invocationRunner/RunState';
import { type HttpInvocation } from '../../src/azureInvoke/models/azInvokeHttpSchema';
import { listHttpInvocationsTool } from '../../src/chat/tools/azureInvoke/listHttpInvocationsTool';
import { accountChain, createInvoke, createInvokeWithEditors, getTreeItem, request, runEditorScript, testServer, useInvokeTestServer } from './azureInvokeTestUtils';
import { invokeErrorPatterns } from './invokeTestExpectations';

const chainErrorPatterns = {
    invalidBindingName: /other than guid/,
    prerequisiteFailed: /prerequisite returned a non-success/,
    prerequisiteBlocked: /Not run because a prerequisite failed/,
    dependencyCycle: /cycle/,
    missingDependency: /unavailable/,
    invocationBusy: /already running/,
};

suite('Azure Invoke request chains', () => {
    useInvokeTestServer();

    // ---- Planning and binding resolution ----

    test('plans each prerequisite once, before the requests that need it, with the target last', () => {
        // target needs left and right, and both of them need shared.
        const shared = { id: 'shared', name: 'Shared', request: request() };
        const left = { id: 'left', name: 'Left', request: request({ dependsOn: [shared.id] }) };
        const right = { id: 'right', name: 'Right', request: request({ dependsOn: [shared.id] }) };
        const target = { id: 'target', name: 'Target', request: request({ dependsOn: [left.id, right.id] }) };
        const invocations = [shared, left, right, target];

        const plan = planInvocationChain(target, id => invocations.find(invocation => invocation.id === id));

        assert.deepStrictEqual(plan.map(invocation => invocation.id), [shared.id, left.id, right.id, target.id]);
    });

    test('generated inputs reject reserved binding names and invalid or stale linked request fields', async () => {
        const invoke = await createInvokeWithEditors();
        const source = { id: 'input-source', name: 'Input source', request: request({ method: 'POST', body: '{"email":"invoke-{{guid}}@example.com"}' }) };
        const target = {
            id: 'use-input', name: 'Use input',
            request: request({ query: [{ name: 'email', value: '{{email}}' }], bindings: [{ name: 'email', sourceId: source.id, pointer: '/request/body/email' }] }),
        };
        invoke.collection.saveMany([target, source]);
        try {
            const before = testServer.receivedRequests;
            for (const name of ['guid', '', 'a'.repeat(65), 'account id', 'account\nid', 'account{id}']) {
                assert.throws(() => invoke.collection.save({ ...target, request: { ...target.request, bindings: [{ name, sourceId: source.id, pointer: '/body' }] } }), chainErrorPatterns.invalidBindingName);
            }
            await assert.rejects(invoke.chainRunner.sendRequest({ ...target, request: { ...target.request, url: 'http://{{guid}}/echo' } }, { saved: true, runDependencies: true }), invokeErrorPatterns.variableInUrlHost);
            assert.strictEqual(testServer.receivedRequests, before, 'An invalid generator destination ran its prerequisite.');
            await invoke.chainRunner.sendRequest(target, { saved: true, runDependencies: true });
            invoke.collection.save({ ...source, request: { ...source.request, body: '{"email":"changed-{{guid}}@example.com"}' } });
            await assert.rejects(invoke.chainRunner.sendRequest(target, { saved: true }), invokeErrorPatterns.noSuccessfulPrerequisite);
            invoke.collection.save({ ...source, request: { ...source.request, body: 'not JSON' } });
            await assert.rejects(invoke.chainRunner.sendRequest(target, { saved: true, runDependencies: true }), invokeErrorPatterns.invalidLinkedRequestJson);
            invoke.collection.save({ ...source, request: { ...source.request, body: '{}' } });
            await assert.rejects(invoke.chainRunner.sendRequest(target, { saved: true, runDependencies: true }), invokeErrorPatterns.missingBindingField);
        } finally {
            invoke.dispose();
        }
    });

    test('response links preserve JSON types, safely encode values, and select headers, arrays, and escaped keys', async () => {
        const invoke = await createInvokeWithEditors();
        const [source] = accountChain();
        invoke.collection.save(source);
        const target: HttpInvocation = {
            id: 'typed-values', name: 'Use response values',
            request: request({
                method: 'POST', headers: [{ name: 'Content-Type', value: 'application/json' }, { name: 'x-account', value: '{{account-id}}' }],
                query: [{ name: 'id', value: '{{account-id}}' }, { name: 'unused', value: '{{notDefined}}', enabled: false }],
                body: '{"id":"{{account-id}}","count":"{{2faCount}}","active":"{{active}}","nothing":"{{nothing}}","profile":"{{profile}}","text":"Hello {{display}}","first":"{{first}}","escaped":"{{escaped}}","status":"{{status}}","location":"{{location}}"}',
                bindings: [
                    ['account-id', '/body/id'], ['2faCount', '/body/count'], ['active', '/body/active'], ['nothing', '/body/nothing'],
                    ['profile', '/body/profile'], ['display', '/body/profile/name'], ['first', '/body/items/0/id'],
                    ['escaped', '/body/a~1b/~0id'], ['status', '/status'], ['location', '/headers/location'],
                ].map(([name, pointer]) => ({ name, pointer, sourceId: source.id })),
            }),
        };
        invoke.collection.save(target);
        try {
            const result = await invoke.chainRunner.sendRequest(target, { saved: true, runDependencies: true });
            const echo = JSON.parse(result.body);
            const body = JSON.parse(echo.body);
            assert.strictEqual(body.count, 0);
            assert.strictEqual(body.active, false);
            assert.strictEqual(body.nothing, null);
            assert.deepStrictEqual(body.profile, { name: 'A "quoted" name\n' });
            assert.strictEqual(body.text, 'Hello A "quoted" name\n');
            assert.strictEqual(body.first, 'first');
            assert.strictEqual(body.escaped, 42);
            assert.strictEqual(body.status, 201);
            assert.strictEqual(body.location, `${testServer.baseUrl}/accounts/${encodeURIComponent(body.id)}`);
            assert.strictEqual(echo.headers['x-account'], body.id);
            assert.strictEqual(new URL(echo.url, testServer.baseUrl).searchParams.get('id'), body.id);
            assert.strictEqual(new URL(echo.url, testServer.baseUrl).searchParams.has('unused'), false);
        } finally {
            invoke.dispose();
        }
    });

    // ---- Failure, recovery, and run isolation ----

    // Exercise both an HTTP error response and a connection that closes without a response.
    for (const route of ['/error', '/drop']) {
        test(`requests blocked by prerequisite failures show warning icons (${route})`, async () => {
            const invoke = await createInvokeWithEditors();
            const source = { id: 'failed-prerequisite', name: 'Failing prerequisite', request: request({ url: `${testServer.baseUrl}${route}` }) };
            const middle = { id: 'blocked-middle', name: 'Blocked intermediate', request: request({ dependsOn: [source.id] }) };
            const target = { id: 'blocked-target', name: 'Blocked request', request: request({ dependsOn: [middle.id] }) };
            invoke.collection.saveMany([source, middle, target]);
            const before = testServer.receivedRequests;
            try {
                const editor = invoke.editorManager.open(target, true);
                await runEditorScript(editor, `
                    document.querySelector('#run-chain').click();
                    await waitFor(() => !document.querySelector('#error').hidden);
                    if (!document.querySelector('#error').classList.contains('request-warning')) throw new Error('The blocked request is still presented as a failure.');
                `);
                assert.strictEqual(testServer.receivedRequests, before + 1, 'A blocked request was sent.');
                assert.strictEqual((getTreeItem(invoke, source.id).iconPath as vscode.ThemeIcon).id, 'error');
                for (const invocation of [middle, target]) {
                    assert.strictEqual((getTreeItem(invoke, invocation.id).iconPath as vscode.ThemeIcon).id, 'warning');
                    assert.strictEqual(invoke.chainRunner.getStatus(invocation.id)?.state, 'blocked');
                }
                const definition = listHttpInvocationsTool(invoke.collection, invoke.chainRunner);
                const list = new McpTool(definition.name, definition.execute, definition);
                const statuses = z.object({ structuredContent: z.object({ invocations: z.array(z.object({ status: z.string() })) }) })
                    .parse(await list.executeMcp(undefined, { signal: new AbortController().signal, requestId: 'blocked-status' }));
                assert.deepStrictEqual(statuses.structuredContent.invocations.map(invocation => invocation.status), ['failed', 'blocked', 'blocked']);

                // Repair the prerequisite and verify that the entire chain can run again.
                invoke.collection.save({ ...source, request: request() });
                await invoke.chainRunner.sendRequest(target, { saved: true, runDependencies: true });
                assert.strictEqual(testServer.receivedRequests, before + 4);
                for (const invocation of [source, middle, target]) {
                    assert.strictEqual((getTreeItem(invoke, invocation.id).iconPath as vscode.ThemeIcon).id, 'pass');
                }
            } finally {
                invoke.dispose();
            }
        });
    }

    test('dependent runs reject missing fields, failed or changed prerequisites, and invalid templates without stale fallback', async () => {
        const invoke = await createInvokeWithEditors();
        const [source, target] = accountChain();
        invoke.collection.replaceAll([target, source]);
        try {
            const requestCountBeforeSend = testServer.receivedRequests;
            await assert.rejects(invoke.chainRunner.sendRequest(target, { saved: true }), invokeErrorPatterns.noSuccessfulPrerequisite);
            assert.strictEqual(testServer.receivedRequests, requestCountBeforeSend);

            // A successful prerequisite is not enough if its response is missing the bound field.
            await invoke.chainRunner.sendRequest(source, { saved: true });
            const requestCountAfterPrerequisite = testServer.receivedRequests;
            const targetWithMissingField = {
                ...target,
                request: { ...target.request, bindings: [{ name: 'accountId', sourceId: source.id, pointer: '/body/missing' }] },
            };
            await assert.rejects(invoke.chainRunner.sendRequest(targetWithMissingField, { saved: true }), invokeErrorPatterns.missingBindingField);
            assert.strictEqual(testServer.receivedRequests, requestCountAfterPrerequisite);

            // Establish a working chain, then invalidate its successful result by editing the prerequisite.
            await invoke.chainRunner.sendRequest(target, { saved: true });
            invoke.collection.save({ ...source, request: { ...source.request, body: '{"changed":true}' } });
            await assert.rejects(invoke.chainRunner.sendRequest(target, { saved: true }), invokeErrorPatterns.noSuccessfulPrerequisite);
            invoke.collection.save({ ...source, request: request({ url: `${testServer.baseUrl}/error` }) });
            const requestCountBeforeFailingChain = testServer.receivedRequests;
            await assert.rejects(invoke.chainRunner.sendRequest(target, { saved: true, runDependencies: true }), chainErrorPatterns.prerequisiteFailed);
            assert.strictEqual(testServer.receivedRequests, requestCountBeforeFailingChain + 1);
            await assert.rejects(invoke.chainRunner.sendRequest(target, { saved: true }), invokeErrorPatterns.noSuccessfulPrerequisite);

            // A malformed target must fail preflight before the now-valid prerequisite can run.
            invoke.collection.save(source);
            const beforeInvalid = testServer.receivedRequests;
            for (const invalid of [
                { ...target.request, url: `${testServer.baseUrl}/accounts/{{missing}}` },
                { ...target.request, url: 'http://{{accountId}}/accounts' },
                { ...target.request, url: `${testServer.baseUrl}/accounts/{id}` },
                { ...target.request, method: 'POST' as const, body: '{"id":{{accountId}}}' },
                { ...target.request, method: 'POST' as const, body: '{"{{guid}}":"value"}' },
            ]) {
                await assert.rejects(invoke.chainRunner.sendRequest({ ...target, request: invalid }, { saved: true, runDependencies: true }));
            }
            assert.strictEqual(testServer.receivedRequests, beforeInvalid, 'An invalid target ran a mutating prerequisite.');
        } finally {
            invoke.dispose();
        }
    });

    test('dependency graphs reject cycles and missing sources and execute shared prerequisites only once', async () => {
        const invoke = await createInvokeWithEditors();
        const [source, target] = accountChain();
        const left = { ...target, id: 'left', name: 'Left' };
        const right = { ...target, id: 'right', name: 'Right' };
        const root = { id: 'root', name: 'Both', request: request({ dependsOn: [left.id, right.id] }) };
        invoke.collection.replaceAll([root, left, right, source]);
        try {
            assert.throws(() => invoke.collection.save({ ...source, request: { ...source.request, dependsOn: [root.id] } }), chainErrorPatterns.dependencyCycle);
            assert.throws(() => invoke.collection.save({ ...root, request: request({ dependsOn: ['missing'] }) }), chainErrorPatterns.missingDependency);
            const content = serializeInvocationCollection([source, target]);
            const file = JSON.parse(content);
            assert.throws(() => parseInvocationCollection(JSON.stringify({ ...file, invocations: file.invocations.slice(1) })), chainErrorPatterns.missingDependency);
            assert.deepStrictEqual(parseInvocationCollection(content), [source, target]);
            const before = testServer.receivedRequests;
            const accounts = testServer.accountBodies.length;
            await invoke.chainRunner.sendRequest(root, { saved: true, runDependencies: true });
            assert.strictEqual(testServer.receivedRequests, before + 4);
            assert.strictEqual(testServer.accountBodies.length, accounts + 1);
            await invoke.chainRunner.sendRequest(root, { saved: true });
            assert.strictEqual(testServer.receivedRequests, before + 5);
            await invoke.chainRunner.sendRequest(source, { saved: true });
            const afterSource = testServer.receivedRequests;
            await assert.rejects(invoke.chainRunner.sendRequest(root, { saved: true }), invokeErrorPatterns.noSuccessfulPrerequisite);
            assert.strictEqual(testServer.receivedRequests, afterSource, 'An old transitive result was reused.');
        } finally {
            invoke.dispose();
        }
    });

    test('chain cancellation aborts its prerequisite and overlapping runs cannot repeat side effects', async () => {
        const invoke = await createInvokeWithEditors();
        const source = { id: 'slow-source', name: 'Slow source', request: request({ url: `${testServer.baseUrl}/slow` }) };
        const target = { id: 'after-slow', name: 'After slow', request: request({ dependsOn: [source.id] }) };
        invoke.collection.replaceAll([source, target]);
        const abort = new AbortController();
        // Wait until the server has received the prerequisite before trying to run it again.
        const prerequisiteStarted = new Promise<void>(resolve => testServer.server.once('request', () => resolve()));
        const requestCountBeforeRun = testServer.receivedRequests;
        const chainRun = invoke.chainRunner.sendRequest(target, { signal: abort.signal, saved: true, runDependencies: true });
        try {
            await prerequisiteStarted;
            await assert.rejects(invoke.chainRunner.sendRequest(source, { saved: true }), chainErrorPatterns.invocationBusy);
            abort.abort();
            await assert.rejects(chainRun, isUserCancelledError);
            assert.strictEqual(testServer.receivedRequests, requestCountBeforeRun + 1);

            // Sending only the target cannot reuse a cancelled prerequisite.
            await assert.rejects(invoke.chainRunner.sendRequest(target, { saved: true }), invokeErrorPatterns.noSuccessfulPrerequisite);
            assert.strictEqual(testServer.receivedRequests, requestCountBeforeRun + 1);
        } finally {
            abort.abort();
            await chainRun.catch(() => { /* no-op */ });
            invoke.dispose();
        }
    });

    test('a rejected overlapping Send leaves the active chain\'s finished prerequisite usable', async () => {
        const invoke = await createInvokeWithEditors();
        const [source, reader] = accountChain();
        const slow = { id: 'slow-after-source', name: 'Slow after source', request: request({ url: `${testServer.baseUrl}/slow`, dependsOn: [source.id] }) };
        invoke.collection.saveMany([source, reader, slow]);
        const abort = new AbortController();
        // Wait until the source has succeeded and the chain is waiting on the slow request.
        const slowStarted = new Promise<void>(resolve => {
            const onRequest = (incoming: IncomingMessage): void => {
                if (incoming.url === '/slow') {
                    testServer.server.off('request', onRequest);
                    resolve();
                }
            };
            testServer.server.on('request', onRequest);
        });
        const chainRun = invoke.chainRunner.sendRequest(slow, { signal: abort.signal, saved: true, runDependencies: true });
        try {
            await slowStarted;
            const sourceStatus = invoke.chainRunner.getStatus(source.id);
            assert.strictEqual(sourceStatus?.state, InvocationRunState.Succeeded);

            await assert.rejects(invoke.chainRunner.sendRequest(source, { saved: true }), chainErrorPatterns.invocationBusy);
            assert.strictEqual(invoke.chainRunner.getStatus(source.id), sourceStatus, 'A rejected Send changed the active run\'s status.');
            // The source's output is still current, so another request can use it.
            await invoke.chainRunner.sendRequest(reader, { saved: true });
        } finally {
            abort.abort();
            await chainRun.catch(() => { /* no-op */ });
            invoke.dispose();
        }
    });

    test('freshness checks read each shared prerequisite once instead of once per path', async () => {
        const invoke = await createInvokeWithEditors();
        // Each level has two requests that both need both requests of the level below, so the number of paths doubles per level.
        const invocations: HttpInvocation[] = [];
        let below: string[] = [];
        for (let level = 0; level < 12; level++) {
            const ids = [`level-${level}-a`, `level-${level}-b`];
            invocations.push(...ids.map(id => ({ id, name: id, request: request(level ? { dependsOn: below } : {}) })));
            below = ids;
        }
        const target = { id: 'shared-target', name: 'Shared target', request: request({ dependsOn: below }) };
        invoke.collection.replaceAll([...invocations, target]);
        try {
            await invoke.chainRunner.sendRequest(target, { saved: true, runDependencies: true });

            const get = invoke.collection.get.bind(invoke.collection);
            let reads = 0;
            invoke.collection.get = id => {
                reads++;
                return get(id);
            };
            await invoke.chainRunner.sendRequest(target, { saved: true });
            // Planning reads once per dependency edge, and the freshness check once per request.
            assert.ok(reads <= 4 * (invocations.length + 1), `Expected a linear number of definition reads, got ${reads}.`);
        } finally {
            invoke.dispose();
        }
    });

    test('releasing an invocation frees its run state and cancels its in-flight run', async () => {
        const invoke = createInvoke();
        const runState = () => (invoke.chainRunner as unknown as { state: RunState }).state;
        const [source, target] = accountChain();
        const slow = { id: 'slow-release', name: 'Slow release', request: request({ url: `${testServer.baseUrl}/slow` }) };
        invoke.collection.replaceAll([source, target, slow]);
        try {
            await invoke.chainRunner.sendRequest(target, { saved: true, runDependencies: true });
            invoke.chainRunner.getInvocationRunner(target.id);
            invoke.chainRunner.release(target.id);
            assert.strictEqual(invoke.chainRunner.getStatus(target.id), undefined);
            assert.ok(!runState().outputs.has(target.id) && !runState().invocationRunners.has(target.id));
            assert.ok(runState().outputs.has(source.id), 'Releasing one invocation freed another.');

            // Releasing a prerequisite makes its dependents stale.
            await invoke.chainRunner.sendRequest(target, { saved: true });
            invoke.chainRunner.release(source.id);
            await assert.rejects(invoke.chainRunner.sendRequest(target, { saved: true }), invokeErrorPatterns.noSuccessfulPrerequisite);

            // Releasing a running invocation cancels it and clears its reservation.
            const started = new Promise<void>(resolve => testServer.server.once('request', () => resolve()));
            const run = invoke.chainRunner.sendRequest(slow, { saved: true });
            await started;
            invoke.chainRunner.release(slow.id);
            await assert.rejects(run, isUserCancelledError);
            assert.strictEqual(runState().reservedIds.size, 0);
            assert.strictEqual(invoke.chainRunner.getStatus(slow.id), undefined);
        } finally {
            invoke.dispose();
        }
    });

    test('cached outputs of invocations removed from the collection are dropped', async () => {
        const invoke = createInvoke();
        const first = { id: 'removed-output', name: 'Removed', request: request() };
        const second = { id: 'kept-output', name: 'Kept', request: request() };
        invoke.collection.replaceAll([first, second]);
        const outputs = () => (invoke.chainRunner as unknown as { state: RunState }).state.outputs;
        try {
            await invoke.chainRunner.sendRequest(first, { saved: true });
            await invoke.chainRunner.sendRequest(second, { saved: true });
            invoke.collection.replaceAll([second]);
            await invoke.chainRunner.sendRequest(second, { saved: true });
            assert.deepStrictEqual([...outputs().keys()], [second.id]);
        } finally {
            invoke.dispose();
        }
    });

    test('a rerun prerequisite is not retained by its dependents, yet still makes them stale', async () => {
        const invoke = createInvoke();
        const [source, middle] = accountChain();
        const last = { id: 'last-in-chain', name: 'Last', request: request({ dependsOn: [middle.id] }) };
        invoke.collection.replaceAll([source, middle, last]);
        const outputs = () => (invoke.chainRunner as unknown as { state: RunState }).state.outputs;
        try {
            await invoke.chainRunner.sendRequest(last, { saved: true, runDependencies: true });
            const firstSource = outputs().get(source.id)!;
            assert.deepStrictEqual([...outputs().get(middle.id)!.inputRunIds], [[source.id, firstSource.runId]]);

            await invoke.chainRunner.sendRequest(source, { saved: true });
            assert.notStrictEqual(outputs().get(source.id)!.runId, firstSource.runId);
            assert.ok(![...outputs().values()].some(output => 'inputs' in output), 'Outputs still hold prerequisite outputs.');
            // The middle output was built from the superseded run, so the last request cannot reuse it.
            await assert.rejects(invoke.chainRunner.sendRequest(last, { saved: true }), invokeErrorPatterns.noSuccessfulPrerequisite);
        } finally {
            invoke.dispose();
        }
    });

    test('a run that finishes while its invocation is released does not cache output', async () => {
        const invoke = createInvoke();
        const target = { id: 'released-on-finish', name: 'Released on finish', request: request() };
        invoke.collection.replaceAll([target]);
        const state = (invoke.chainRunner as unknown as { state: RunState }).state;
        // Release as soon as the response is published, before the run caches its output.
        const listener = invoke.chainRunner.onDidChangeStatus(() => {
            if (invoke.chainRunner.getStatus(target.id)?.state === InvocationRunState.Succeeded) {
                invoke.chainRunner.release(target.id);
            }
        });
        try {
            await invoke.chainRunner.sendRequest(target, { saved: true });
            assert.ok(!state.outputs.has(target.id), 'A released invocation cached its output.');
            assert.strictEqual(invoke.chainRunner.getStatus(target.id), undefined);
        } finally {
            listener.dispose();
            invoke.dispose();
        }
    });

    test('a request that fails preflight replaces its previous result without sending anything', async () => {
        const invoke = await createInvokeWithEditors();
        const [source, target] = accountChain();
        invoke.collection.saveMany([source, target]);
        const assertNotSent = (id: string, state: InvocationRunState, error: RegExp): void => {
            assert.strictEqual(invoke.chainRunner.getStatus(id)?.state, state);
            const messages = invoke.chainRunner.getInvocationRunner(id).messages;
            const result = messages[messages.length - 1];
            assert.ok(result.command === 'requestError' && error.test(result.message), 'Replay did not end with the new error.');
            assert.ok(!messages.some(message => message.command === 'response'), 'Replay still includes the previous response.');
        };
        try {
            await invoke.chainRunner.sendRequest(target, { saved: true, runDependencies: true });
            const before = testServer.receivedRequests;

            // The target's own template is invalid, so the target fails.
            const variablePort = { ...target, request: { ...target.request, url: 'http://localhost:{{port}}/accounts' } };
            await assert.rejects(invoke.chainRunner.sendRequest(variablePort, { runDependencies: true }), invokeErrorPatterns.variableInUrlHost);
            assertNotSent(target.id, InvocationRunState.Failed, invokeErrorPatterns.variableInUrlHost);

            // A prerequisite's template is invalid, so the prerequisite fails and the target is blocked.
            await invoke.chainRunner.sendRequest(source, { saved: true });
            const sourceStatus = invoke.chainRunner.getStatus(source.id);
            invoke.collection.save({ ...source, request: { ...source.request, url: 'http://{{guid}}/accounts' } });
            await assert.rejects(invoke.chainRunner.sendRequest(target, { saved: true, runDependencies: true }), chainErrorPatterns.prerequisiteBlocked);
            assertNotSent(source.id, InvocationRunState.Failed, invokeErrorPatterns.variableInUrlHost);
            assertNotSent(target.id, InvocationRunState.Blocked, chainErrorPatterns.prerequisiteBlocked);
            assert.notStrictEqual(invoke.chainRunner.getStatus(source.id)?.lastRun, sourceStatus?.lastRun, 'A failure without an attempt kept the previous run time.');

            // A target that can't be planned fails the same way.
            invoke.collection.save(source);
            await invoke.chainRunner.sendRequest(target, { saved: true, runDependencies: true });
            const afterRecovery = testServer.receivedRequests;
            await assert.rejects(invoke.chainRunner.sendRequest({ ...target, request: { ...target.request, dependsOn: ['missing'] } }), chainErrorPatterns.missingDependency);
            assertNotSent(target.id, InvocationRunState.Failed, chainErrorPatterns.missingDependency);

            assert.strictEqual(testServer.receivedRequests, afterRecovery);
            assert.strictEqual(afterRecovery, before + 3, 'A request that failed preflight was sent.');
        } finally {
            invoke.dispose();
        }
    });

    test('a variable port is not shared with Copilot and reports the fixed-host error', async () => {
        const invoke = await createInvokeWithEditors();
        const target = { id: 'variable-port', name: 'Variable port', request: request({ url: 'http://localhost:{{port}}/api' }) };
        try {
            assert.strictEqual(invoke.chainRunner.canShareResponseWithCopilot(target), false);
            assert.strictEqual(invoke.chainRunner.canShareResponseWithCopilot({ ...target, request: request() }), true);
            await assert.rejects(invoke.chainRunner.sendRequest(target), invokeErrorPatterns.variableInUrlHost);
        } finally {
            invoke.dispose();
        }
    });

    test('non-loopback targets are blocked before any request in their chain is sent', async () => {
        const address = Object.values(os.networkInterfaces()).flat().find(address => address?.family === 'IPv4' && !address.internal);
        assert.ok(address);
        let remoteRequests = 0;
        const fixture = createServer((_request, response) => {
            remoteRequests++;
            response.end('private non-local response');
        });
        await new Promise<void>(resolve => fixture.listen(0, address.address, resolve));
        const invoke = await createInvokeWithEditors();
        const [source] = accountChain();
        const target = { id: 'non-local-target', name: 'Remote request', request: request({ url: `http://${address.address}:${(fixture.address() as AddressInfo).port}/echo`, dependsOn: [source.id] }) };
        invoke.collection.saveMany([source, target]);
        const before = testServer.receivedRequests;
        const accounts = testServer.accountBodies.length;
        try {
            const editor = invoke.editorManager.open(target, true);
            await runEditorScript(editor, `
                for (const action of ['#run-chain', '#send']) {
                    document.querySelector('#error').hidden = true;
                    document.querySelector(action).click();
                    await waitFor(() => !document.querySelector('#error').hidden);
                    if (!${invokeErrorPatterns.loopbackOnly}.test(document.querySelector('#error').textContent)) throw new Error(action + ' did not explain the local-only limit.');
                    if (!document.querySelector('#response-body').hidden) throw new Error(action + ' displayed a response.');
                }
            `);
            await assert.rejects(invoke.chainRunner.sendRequest(target, { saved: true, runDependencies: true }), invokeErrorPatterns.loopbackOnly);
            assert.strictEqual(remoteRequests, 0, 'A non-loopback request was sent.');
            assert.strictEqual(testServer.receivedRequests, before, 'A local prerequisite ran before the chain was rejected.');
            assert.strictEqual(testServer.accountBodies.length, accounts);
            assert.deepStrictEqual(invoke.collection.get(target.id), target, 'Remote URLs can still be saved.');
        } finally {
            invoke.dispose();
            fixture.closeAllConnections();
            await new Promise<void>((resolve, reject) => fixture.close(error => error ? reject(error) : resolve()));
        }
    });
});
