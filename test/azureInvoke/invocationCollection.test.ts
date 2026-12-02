/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as fs from 'fs-extra';
import * as path from 'path';
import { parseInvocationCollection, serializeInvocationCollection } from '../../src/azureInvoke/collectionFile';
import { currentCollectionVersion } from '../../src/azureInvoke/models/collectionSchema';
import { createInvoke, invocation, request, useInvokeTestServer } from './azureInvokeTestUtils';

// Match versioned inputs, including optional trigger suffixes, but not .expected.json files.
const inputFixtureNamePattern = /^v\d+(?:-[\w-]+)?\.json$/;
const collectionErrorPatterns = {
    newerVersion: /newer version/,
    invalidInvocationTags: /invalid invocation or an unsupported trigger or schema version/,
    duplicateInvocationIds: /duplicate invocation IDs/,
};

suite('Azure Invoke collection', () => {
    useInvokeTestServer();

    // ---- Collection file format ----

    test('every saved collection format version still loads and saves as the current format', async () => {
        // See test/azureInvoke/fixtures/collections/README.md. Each vN.json must turn into its vN.expected.json.
        const fixturesDirectory = path.join(__dirname, 'fixtures', 'collections');
        const inputFixtureNames = (await fs.readdir(fixturesDirectory)).filter(file => inputFixtureNamePattern.test(file));
        assert.ok(inputFixtureNames.length > 0);
        assert.ok(inputFixtureNames.includes(`v${currentCollectionVersion}.json`), 'Add a fixture for the current collection format version.');

        for (const inputFixtureName of inputFixtureNames) {
            const inputJson = await fs.readFile(path.join(fixturesDirectory, inputFixtureName), 'utf8');
            const roundTrippedCollection = JSON.parse(serializeInvocationCollection(parseInvocationCollection(inputJson)));
            const expectedFixtureName = inputFixtureName.replace('.json', '.expected.json');
            const expectedJson = await fs.readFile(path.join(fixturesDirectory, expectedFixtureName), 'utf8');
            assert.strictEqual(roundTrippedCollection.version, currentCollectionVersion, inputFixtureName);
            assert.deepStrictEqual(roundTrippedCollection, JSON.parse(expectedJson), inputFixtureName);
        }

        // A newer file is refused rather than partly read, so this build can't drop fields it doesn't know.
        assert.throws(() => parseInvocationCollection(JSON.stringify({ version: currentCollectionVersion + 1, invocations: [] })), collectionErrorPatterns.newerVersion);
    });

    test('round trips a versioned collection with all request fields', () => {
        const saved = invocation();
        assert.deepStrictEqual(parseInvocationCollection(serializeInvocationCollection([saved])), [saved]);
        assert.deepStrictEqual(parseInvocationCollection(serializeInvocationCollection([])), []);
    });

    test('saves a linked value as its source and selector, never a resolved value', () => {
        const source = { ...invocation(), id: 'sign-in' };
        const binding = { name: 'token', sourceId: source.id, pointer: '/body/accessToken', value: 'resolved-token' };
        const target = { id: 'profile', name: 'Profile', request: request({ headers: [{ name: 'Authorization', value: 'Bearer {{token}}' }], bindings: [binding] }) };

        const serialized = serializeInvocationCollection([source, target]);
        assert.ok(!serialized.includes('resolved-token'));
        assert.deepStrictEqual(parseInvocationCollection(serialized)[1].request.bindings, [{ name: 'token', sourceId: source.id, pointer: '/body/accessToken' }]);
    });

    test('rejects a whole collection when an entry has missing or unsupported version tags', () => {
        const supported = { ...invocation(), trigger: 'http', schemaVersion: 1 };
        for (const tags of [
            {},
            { trigger: 'http' },
            { schemaVersion: 1 },
            { trigger: 'timer', schemaVersion: 1 },
            { trigger: 'http', schemaVersion: 2 },
            { trigger: 'http', schemaVersion: '1' },
        ]) {
            const unsupported = { ...invocation(), ...tags };
            assert.throws(
                () => parseInvocationCollection(JSON.stringify({ version: 1, invocations: [supported, unsupported] })),
                collectionErrorPatterns.invalidInvocationTags,
            );
        }
    });

    test('rejects invalid collections without replacing existing saved invocations', () => {
        const invoke = createInvoke();
        const saved = invocation();
        invoke.collection.save(saved);
        const entry = { ...saved, trigger: 'http', schemaVersion: 1 };
        try {
            for (const invalid of [
                'private-value invalid JSON',
                'null',
                '[]',
                JSON.stringify({ version: currentCollectionVersion + 1, invocations: [] }),
                JSON.stringify({ version: 1, invocations: {} }),
                JSON.stringify({ version: 1, invocations: [entry, entry] }),
                JSON.stringify({ version: 1, invocations: [{ ...entry, name: ' ' }] }),
                JSON.stringify({ version: 1, invocations: [{ ...entry, name: 'a\nb' }] }),
                ...[null, 42, '', ' ', 'a\nb', 'a'.repeat(101)].map(group => JSON.stringify({ version: 1, invocations: [{ ...entry, group }] })),
                JSON.stringify({ version: 1, invocations: [{ ...entry, request: { ...entry.request, method: 'TRACE' } }] }),
                JSON.stringify({ version: 1, invocations: [{ ...entry, request: { ...entry.request, body: 'x'.repeat(5 * 1024 * 1024 + 1) } }] }),
            ]) {
                assert.throws(() => invoke.collection.replaceAll(parseInvocationCollection(invalid)), (error: unknown) =>
                    error instanceof Error && !error.message.includes('private-value'));
                assert.deepStrictEqual(invoke.collection.list(), [saved]);
            }
            assert.throws(() => invoke.collection.replaceAll([saved, saved]), collectionErrorPatterns.duplicateInvocationIds);
            assert.deepStrictEqual(invoke.collection.list(), [saved]);
        } finally {
            invoke.dispose();
        }
    });
});
