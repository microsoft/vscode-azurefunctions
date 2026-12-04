/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { createServer, type Server } from 'http';
import { type AddressInfo } from 'net';
import * as vscode from 'vscode';
import { gzipSync } from 'zlib';
import { InvocationCollection } from '../../src/azureInvoke/InvocationCollection';
import { ChainInvocationRunner } from '../../src/azureInvoke/invocationRunner/ChainInvocationRunner';
import { type HttpInvocation, type AzInvokeHttpRequest } from '../../src/azureInvoke/models/azInvokeHttpSchema';
import { AzureInvokeTreeDataProvider } from '../../src/tree/azureInvoke/AzureInvokeTreeDataProvider';
import { InvocationItem } from '../../src/tree/azureInvoke/InvocationItem';

/** A local HTTP server with fixed routes for exercising requests, chains, and failures. */
export const testServer = {
    server: undefined as unknown as Server,
    baseUrl: '',
    receivedRequests: 0,
    accountBodies: [] as string[],
    accountNumber: 0,
};

/** Runs the test server for the duration of the current suite. */
export function useInvokeTestServer(): void {
    suiteSetup(async () => {
        testServer.server = createServer(async (request, response) => {
            testServer.receivedRequests++;
            if (request.url === '/slow') {
                return;
            }
            if (request.url === '/slow-body') {
                response.writeHead(200);
                response.write('waiting');
                return;
            }
            if (request.url === '/slow-gzip-body') {
                // Send half of a gzip body, then stall, so the client is left waiting on decompression.
                const compressed = gzipSync('x'.repeat(64 * 1024));
                response.writeHead(200, { 'content-encoding': 'gzip' });
                response.write(compressed.subarray(0, compressed.length / 2));
                return;
            }
            if (request.url === '/redirect') {
                response.writeHead(302, { location: `${testServer.baseUrl}/echo` });
                response.end('redirect');
                return;
            }
            if (request.url === '/large') {
                response.end('x'.repeat(5 * 1024 * 1024 + 1));
                return;
            }
            if (request.url === '/limit') {
                response.end('x'.repeat(5 * 1024 * 1024));
                return;
            }
            if (request.url === '/private-response') {
                response.writeHead(200, {
                    'content-type': 'text/plain',
                    'set-cookie': 'session=private-cookie',
                    'x-functions-key': 'private-key',
                    'x-custom-secret': 'private-header',
                });
                response.end('private-response-body');
                return;
            }
            if (request.url?.startsWith('/drop')) {
                request.socket.destroy();
                return;
            }
            if (request.url === '/error') {
                response.writeHead(503, { 'content-type': 'application/json' });
                response.end('{"error":"try again"}');
                return;
            }
            const chunks: Buffer[] = [];
            for await (const chunk of request) {
                chunks.push(Buffer.from(chunk));
            }
            response.setHeader('content-type', 'application/json');
            if (request.method === 'POST' && request.url === '/accounts') {
                testServer.accountBodies.push(Buffer.concat(chunks).toString());
                const id = `account/${++testServer.accountNumber} ?#`;
                response.writeHead(201, { location: `${testServer.baseUrl}/accounts/${encodeURIComponent(id)}` });
                response.end(JSON.stringify({ id, count: 0, active: false, nothing: null, profile: { name: 'A "quoted" name\n' }, items: [{ id: 'first' }], 'a/b': { '~id': 42 } }));
                return;
            }
            if (request.method === 'GET' && request.url?.startsWith('/accounts/')) {
                response.end(JSON.stringify({ id: decodeURIComponent(request.url.slice('/accounts/'.length)) }));
                return;
            }
            response.end(JSON.stringify(request.url === '/size' ? { size: Buffer.concat(chunks).length } : {
                method: request.method,
                url: request.url,
                headers: request.headers,
                body: Buffer.concat(chunks).toString(),
            }));
        });
        await new Promise<void>(resolve => testServer.server.listen(0, '127.0.0.1', resolve));
        testServer.baseUrl = `http://127.0.0.1:${(testServer.server.address() as AddressInfo).port}`;
    });

    suiteTeardown(async () => {
        testServer.server.closeAllConnections();
        await new Promise<void>((resolve, reject) => testServer.server.close(error => error ? reject(error) : resolve()));
        testServer.baseUrl = '';
    });
}

export function request(overrides: Partial<AzInvokeHttpRequest> = {}): AzInvokeHttpRequest {
    return { method: 'GET', url: `${testServer.baseUrl}/echo`, headers: [], query: [], body: '', ...overrides };
}

export function accountChain(): [HttpInvocation, HttpInvocation] {
    return [
        { id: 'create-account', name: 'Create account', request: request({ method: 'POST', url: `${testServer.baseUrl}/accounts`, body: '{}' }) },
        {
            id: 'get-account', name: 'Get account',
            request: request({ url: `${testServer.baseUrl}/accounts/{{accountId}}`, bindings: [{ name: 'accountId', sourceId: 'create-account', pointer: '/body/id' }] }),
        },
    ];
}

export function createInvoke() {
    const collection = new InvocationCollection();
    const chainRunner = new ChainInvocationRunner(collection);
    const provider = new AzureInvokeTreeDataProvider(collection, chainRunner);
    return {
        collection, chainRunner, provider,
        dispose(): void {
            provider.dispose();
            chainRunner.dispose();
            collection.dispose();
        },
    };
}

export function getTreeItem(invoke: ReturnType<typeof createInvoke>, id: string): vscode.TreeItem {
    const items = invoke.provider.getChildren().flatMap(item => [item, ...invoke.provider.getChildren(item)]);
    const item = items.find(item => item instanceof InvocationItem && item.id === id);
    assert.ok(item);
    return invoke.provider.getTreeItem(item);
}

export function invocation(): HttpInvocation {
    return {
        id: 'saved-invocation',
        name: "Customer's endpoint",
        request: request({
            method: 'POST',
            headers: [{ name: 'x-functions-key', value: 'example-key' }],
            query: [{ name: 'tag', value: 'a & b' }],
            body: '{"hello":"world"}',
        }),
    };
}
