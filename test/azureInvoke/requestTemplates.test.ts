/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { type AzInvokeHttpRequest, type AzInvokeHttpRequestBinding } from '../../src/azureInvoke/models/azInvokeHttpSchema';
import { prepareAzInvokeHttpRequest } from '../../src/azureInvoke/triggers/http/prepareAzInvokeHttpRequest';
import { resolveRequestBindings, type HttpInvocationResult } from '../../src/azureInvoke/triggers/http/resolveRequestBindings';
import { validateRequestTemplate } from '../../src/azureInvoke/triggers/http/validateRequestTemplate';
import { request } from './azureInvokeTestUtils';
import { invokeErrorPatterns, uuidV4Pattern } from './invokeTestExpectations';

const url = 'http://localhost/accounts';
const sourceId = 'create-account';
const bindingErrorPatterns = {
    invalidResponseJson: /linked response body is not valid JSON/,
    nonPrimitiveTextValue: /must select a string, number, or boolean/,
    dotPathSegment: /cannot be a dot path segment/,
};
const templateErrorPatterns = {
    undeclaredVariable: /variable is not defined/,
    malformedVariable: /form \{\{name\}\}/,
    invalidJsonTemplate: /JSON with quoted placeholders/,
    variableInFieldName: /field values, not field names/,
    unnamedQueryParameter: /Enter a name for each query parameter/,
    routePlaceholder: /Replace route placeholders/,
    invalidUrl: /Enter a valid HTTP or HTTPS URL/,
};

function template(overrides: Partial<AzInvokeHttpRequest> = {}): AzInvokeHttpRequest {
    return request({ method: 'POST', url, ...overrides });
}

function binding(name: string, pointer: string): AzInvokeHttpRequestBinding {
    return { sourceId, name, pointer };
}

function result(responseBody: string, sentBody = ''): HttpInvocationResult {
    return {
        request: template({ body: sentBody }),
        response: { body: responseBody, status: 201, duration: 0, headers: [{ name: 'X-Account', value: 'primary' }] },
    };
}

function unexpectedLookup(): never {
    assert.fail('This template should not need a prerequisite result.');
}

// Bodies that start with '{' but are text: a leading '{{' is a placeholder, and an explicit text Content-Type decides.
const textBodyTemplates: { label: string; body: string; contentType?: string; sent: string | RegExp }[] = [
    { label: 'a leading placeholder with no Content-Type', body: '{{guid}}', sent: uuidV4Pattern },
    { label: 'a leading placeholder with a text/plain Content-Type', body: '{{token}} suffix', contentType: 'text/plain', sent: 'abc123 suffix' },
    { label: 'unquoted JSON-like placeholders with a text/plain Content-Type', body: '{"id": {{accountId}}}', contentType: 'text/plain', sent: '{"id": 42}' },
];

function textBodyTemplate(body: string, contentType: string | undefined): AzInvokeHttpRequest {
    return template({
        body,
        headers: contentType ? [{ name: 'Content-Type', value: contentType }] : [],
        bindings: [binding('token', '/body/token'), binding('accountId', '/body/accountId')],
    });
}

const textBodySource = result('{"token":"abc123","accountId":42}');

suite('Azure Invoke resolveRequestBindings', () => {
    test('preserves selected JSON types, resolves nested values, and leaves the template unchanged', () => {
        const input = template({
            body: '{"items":["{{account}}","{{tags}}","{{active}}","{{empty}}","{{count}}","Count: {{count}}"]}',
            dependsOn: [sourceId],
            bindings: [
                binding('account', '/body/accounts/0'),
                binding('tags', '/body/tags'),
                binding('active', '/body/active'),
                binding('empty', '/body/empty'),
                binding('count', '/body/a~1b/~0count'),
            ],
        });
        const original = structuredClone(input);
        const resolved = resolveRequestBindings(input, id => {
            assert.strictEqual(id, sourceId);
            return result('{"accounts":[{"id":42}],"tags":["trial"],"active":false,"empty":null,"a/b":{"~count":0}}');
        });

        assert.deepStrictEqual(JSON.parse(resolved.body), { items: [{ id: 42 }, ['trial'], false, null, 0, 'Count: 0'] });
        assert.ok(!Object.hasOwn(resolved, 'bindings'));
        assert.ok(!Object.hasOwn(resolved, 'dependsOn'));
        assert.deepStrictEqual(input, original);
    });

    test('reads the sent JSON, response header (by any casing) and status without parsing an empty response body', () => {
        // An empty response body must not prevent bindings that read other parts of the result.
        const resolved = resolveRequestBindings(template({
            body: 'client={{clientId}}; account={{account}}; status={{status}}',
            bindings: [binding('clientId', '/request/body/clientId'), binding('account', '/headers/X-Account'), binding('status', '/status')],
        }), () => result('', '{"clientId":"abc"}'));

        assert.strictEqual(resolved.body, 'client=abc; account=primary; status=201');
    });

    test('encodes URL substitutions and leaves query row values raw for transport', () => {
        const resolved = resolveRequestBindings(template({
            url: `${url}/{{slug}}?filter={{slug}}`,
            headers: [{ name: 'X-Account', value: 'account={{slug}}' }],
            query: [{ name: 'tag', value: '{{slug}}' }, { name: 'ignored', value: '{{missing}}', enabled: false }],
            bindings: [binding('slug', '/body/slug')],
        }), () => result('{"slug":"a/b & c"}'));

        assert.strictEqual(resolved.url, `${url}/a%2Fb%20%26%20c?filter=a%2Fb%20%26%20c`);
        assert.deepStrictEqual(resolved.headers, [{ name: 'X-Account', value: 'account=a/b & c' }]);
        assert.deepStrictEqual(resolved.query, [{ name: 'tag', value: 'a/b & c' }, { name: 'ignored', value: '{{missing}}', enabled: false }]);
    });

    test('uses the same generated UUID throughout a request', () => {
        const resolved = resolveRequestBindings(template({
            url: `${url}/{{guid}}`,
            body: '{"id":"{{guid}}"}',
            headers: [{ name: 'X-Request-ID', value: '{{guid}}' }],
        }), unexpectedLookup);
        const [header] = resolved.headers;

        assert.match(header.value, uuidV4Pattern);
        assert.strictEqual(resolved.url, `${url}/${header.value}`);
        assert.strictEqual(resolved.body, JSON.stringify({ id: header.value }));
    });

    // Cover an unsupported root, a missing field, and array selectors that do not address an item.
    for (const pointer of ['/response/body/id', '/body/missing', '/body/items/length', '/body/items/1']) {
        test(`rejects unavailable selector ${pointer}`, () => {
            const input = template({ body: '{"id":"{{value}}"}', bindings: [binding('value', pointer)] });
            assert.throws(() => resolveRequestBindings(input, () => result('{"id":42,"items":[1]}')), invokeErrorPatterns.missingBindingField);
        });
    }

    test('rejects invalid JSON only on the side selected by the binding', () => {
        const input = template({ body: '{{value}}' });
        const run = result('not JSON', 'also not JSON');
        assert.throws(() => resolveRequestBindings({ ...input, bindings: [binding('value', '/body')] }, () => run), bindingErrorPatterns.invalidResponseJson);
        assert.throws(() => resolveRequestBindings({ ...input, bindings: [binding('value', '/request/body')] }, () => run), invokeErrorPatterns.invalidLinkedRequestJson);
    });

    test('rejects objects embedded in text and dot segments in URL variables', () => {
        const input = template({ body: 'Account: {{value}}', bindings: [binding('value', '/body')] });
        assert.throws(() => resolveRequestBindings(input, () => result('{"id":42}')), bindingErrorPatterns.nonPrimitiveTextValue);
        for (const segment of ['.', '..']) {
            assert.throws(() => resolveRequestBindings({ ...input, url: `${url}/{{value}}` }, () => result(JSON.stringify(segment))), bindingErrorPatterns.dotPathSegment);
        }
    });

    for (const { label, body, contentType, sent } of textBodyTemplates) {
        test(`sends ${label} as text`, () => {
            const resolved = resolveRequestBindings(textBodyTemplate(body, contentType), () => textBodySource);
            if (typeof sent === 'string') {
                assert.strictEqual(resolved.body, sent);
            } else {
                assert.match(resolved.body, sent);
            }
        });
    }
});

suite('Azure Invoke validateRequestTemplate', () => {
    test('accepts known placeholders in values without changing the saved template', () => {
        const input = template({
            url: `${url}/{{2fa-code}}`,
            body: '[{"account":{"id":"{{2fa-code}}","clientId":"{{guid}}"}}]',
            headers: [{ name: 'X-Account', value: '{{2fa-code}}' }, { name: '{{ignored}}', value: '{{broken', enabled: false }],
            query: [{ name: 'id', value: '{{2fa-code}}' }, { name: '{{ignored}}', value: '{{undeclared}}', enabled: false }],
            bindings: [binding('2fa-code', '/body/code')],
        });
        const original = structuredClone(input);

        assert.strictEqual(validateRequestTemplate(input), undefined);
        assert.deepStrictEqual(input, original);
    });

    test('accepts plain text placeholders when a JSON content type is disabled', () => {
        validateRequestTemplate(template({
            body: 'Client: {{guid}}',
            headers: [{ name: 'Content-Type', value: 'application/json', enabled: false }],
        }));
    });

    test('accepts whitespace around a saved URL, as URL parsing does', () => {
        const input = template({ url: ` \n${url}/{{itemId}} `, bindings: [binding('itemId', '/body/id')] });
        validateRequestTemplate(input);

        const resolved = resolveRequestBindings(input, () => result('{"id":42}'));
        assert.strictEqual(prepareAzInvokeHttpRequest(resolved).url.href, `${url}/42`);
    });

    test('checks route placeholders on the template, so linked values may contain braces', () => {
        const input = template({ url: `${url}/{{itemId}}`, bindings: [binding('itemId', '/body/id')] });
        validateRequestTemplate(input);

        const resolved = resolveRequestBindings(input, () => result('{"id":"{abc}"}'));
        assert.strictEqual(resolved.url, `${url}/%7Babc%7D`);
        assert.strictEqual(prepareAzInvokeHttpRequest(resolved).url.pathname, '/accounts/%7Babc%7D');
    });

    for (const { label, body, contentType } of textBodyTemplates) {
        test(`accepts ${label}`, () => {
            validateRequestTemplate(textBodyTemplate(body, contentType));
        });
    }

    test('checks JSON-escaped placeholder names the same way sending resolves them', () => {
        const bindings = [binding('accountId', '/body/id')];
        assert.throws(() => validateRequestTemplate(template({ body: '{"id":"{{mi\\u0073sing}}"}', bindings })), templateErrorPatterns.undeclaredVariable);

        const input = template({ body: '{"id":"{{acc\\u006funtId}}"}', bindings });
        validateRequestTemplate(input);
        assert.strictEqual(resolveRequestBindings(input, () => result('{"id":42}')).body, '{"id":42}');
    });

    const invalidTemplates: { label: string; overrides: Partial<AzInvokeHttpRequest>; error: RegExp }[] = [
        // Placeholder syntax and placement.
        { label: 'a variable in the host', overrides: { url: 'http://{{guid}}/accounts' }, error: invokeErrorPatterns.variableInUrlHost },
        { label: 'a variable in the host after leading whitespace', overrides: { url: ' http://{{guid}}/accounts' }, error: invokeErrorPatterns.variableInUrlHost },
        { label: 'an undeclared variable', overrides: { body: 'Client: {{missing}}' }, error: templateErrorPatterns.undeclaredVariable },
        { label: 'a malformed variable', overrides: { body: 'Client: {{guid' }, error: templateErrorPatterns.malformedVariable },
        // Send-time resolution rejects a stray '}}' too, so preflight must catch it before prerequisites run.
        { label: 'a stray closing brace', overrides: { body: 'Client: {{guid}} }}' }, error: templateErrorPatterns.malformedVariable },
        { label: 'an unquoted JSON variable', overrides: { body: '{"id":{{guid}}}' }, error: templateErrorPatterns.invalidJsonTemplate },
        {
            label: 'plain text declared as JSON',
            overrides: { body: 'Client: {{guid}}', headers: [{ name: 'CONTENT-TYPE', value: 'application/json' }] },
            error: templateErrorPatterns.invalidJsonTemplate,
        },
        { label: 'a variable in a nested JSON field name', overrides: { body: '{"accounts":[{"{{guid}}":1}]}' }, error: templateErrorPatterns.variableInFieldName },
        { label: 'a variable in an enabled header name', overrides: { headers: [{ name: 'X-{{guid}}', value: 'value' }] }, error: templateErrorPatterns.variableInFieldName },
        { label: 'a variable in an enabled query name', overrides: { query: [{ name: '{{guid}}', value: 'value' }] }, error: templateErrorPatterns.variableInFieldName },

        // Requests must satisfy HTTP validation even when their placeholders are valid.
        { label: 'a body on GET', overrides: { method: 'GET', body: 'data' }, error: invokeErrorPatterns.bodyOnGetOrHead },
        { label: 'a body on HEAD', overrides: { method: 'HEAD', body: 'data' }, error: invokeErrorPatterns.bodyOnGetOrHead },
        { label: 'an unnamed query parameter', overrides: { query: [{ name: '', value: '{{guid}}' }] }, error: templateErrorPatterns.unnamedQueryParameter },
        { label: 'an unparsable URL', overrides: { url: 'http://local host/accounts' }, error: templateErrorPatterns.invalidUrl },

        // Route syntax that Invoke does not fill in.
        { label: 'a braced route placeholder', overrides: { url: `${url}/{id}` }, error: templateErrorPatterns.routePlaceholder },
        { label: 'an encoded route placeholder', overrides: { url: `${url}/%7Bid%7D` }, error: templateErrorPatterns.routePlaceholder },
        { label: 'a colon route placeholder', overrides: { url: `${url}/:id` }, error: templateErrorPatterns.routePlaceholder },
    ];

    for (const { label, overrides, error } of invalidTemplates) {
        test(`rejects ${label}`, () => {
            assert.throws(() => validateRequestTemplate(template(overrides)), error);
        });
    }
});
