/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../localize';
import { type HttpHeaderOrQueryParameter, type AzInvokeHttpRequest } from '../../models/httpSchema';
import { prepareHttpRequest, validateRequestMethodAndBody } from './prepareHttpRequest';
import { assertWellFormedPlaceholders, httpAuthorityPattern, placeholderPattern, shouldExpectJsonBody } from './requestTemplateRules';

const placeholderTempValue = 'value';

/**
 * Checks a request template before any prerequisites run. Uses stand-in values in a copy and returns nothing on success.
 */
export function validateRequestTemplate(request: AzInvokeHttpRequest): void {
    validateRequestMethodAndBody(request);

    const authority = httpAuthorityPattern.exec(request.url)?.[0];
    if (!authority || authority.includes('{{')) {
        throw new Error(localize('azureInvoke.variableHost', 'Use a fixed HTTP or HTTPS host. Response variables cannot change the protocol, host, or URL credentials.'));
    }

    const allowedPlaceholderNames = new Set(request.bindings?.map(binding => binding.name));
    // Allow {{guid}} so users can ask Invoke for a new ID at send time instead of linking a value from another request.
    allowedPlaceholderNames.add('guid');

    // Check that the request can be prepared before the real values are available.
    const substitutePlaceholdersForValidation = (template: string): string => {
        return template.replace(placeholderPattern, (_match, name: string) => {
            if (!allowedPlaceholderNames.has(name)) {
                throw new Error(localize('azureInvoke.unknownVariable', 'A variable is not defined. Use {{guid}} for a generated UUID or add its source link in Dependencies before sending.'));
            }
            return placeholderTempValue;
        });
    };

    // Copies one header or query row, replacing placeholders in its value only when enabled.
    const prepareParamForValidation = (param: HttpHeaderOrQueryParameter): HttpHeaderOrQueryParameter => {
        // Disabled rows are not sent, so their placeholders do not need to resolve.
        if (param.enabled === false) {
            return { ...param };
        }

        if (param.name.includes('{{')) {
            throw new Error(localize('azureInvoke.variableFieldName', 'Use variables in field values, not field names.'));
        }

        assertWellFormedPlaceholders(param.value);
        return { ...param, value: substitutePlaceholdersForValidation(param.value) };
    };

    assertWellFormedPlaceholders(request.url);

    const body = request.body;
    // Match resolveRequestBindings: only bodies with placeholder syntax are resolved, and JSON is checked value by value
    // because a nested object legitimately ends in '}}'.
    if (body.includes('{{')) {
        let parsed: unknown;
        let isJson = true;
        try {
            parsed = JSON.parse(body);
        } catch {
            if (shouldExpectJsonBody(request)) {
                throw new Error(localize('azureInvoke.variableJson', 'Use valid JSON with quoted placeholders, such as {"id":"{{accountId}}"}, in a linked JSON body.'));
            }
            isJson = false;
        }

        if (isJson) {
            validateJsonTemplate(parsed);
        } else {
            assertWellFormedPlaceholders(body);
        }
    }

    const { url } = prepareHttpRequest({
        ...request,
        url: substitutePlaceholdersForValidation(request.url),
        body: substitutePlaceholdersForValidation(body),
        headers: request.headers.map(prepareParamForValidation),
        query: request.query.map(prepareParamForValidation),
    });

    // Check route placeholders on the template as typed, with {{name}} replaced by a plain stand-in, not after linked
    // values are filled in. A linked value may itself contain braces, such as a braced GUID:
    //   `/api/items/{{itemId}}` with itemId `{abc}` -> sent as `/api/items/%7Babc%7D` (allowed)
    //   `/api/items/{id}` typed in the template           -> rejected here
    assertNoRoutePlaceholders(url);
}

/**
 * Rejects unfilled route placeholders: raw or percent-encoded braces such as {id} or %7Bid%7D,
 * or a whole colon-prefixed segment such as /:id.
 */
function assertNoRoutePlaceholders(url: URL): void {
    if (/(?:\{|%7b)[^/]*(?:\}|%7d)|\/:[a-z_][\w-]*(?=\/|$)/i.test(url.pathname)) {
        throw new Error(localize('azureInvoke.fillRouteValues', 'Replace route placeholders like {0} or {1} with a value, such as {2}, or use an Invoke variable like {3}.', '{id}', ':id', '123', '{{id}}'));
    }
}

/**
 * Walks a parsed JSON body depth-first using a stack.
 * The body is the root, and object values and array items are its children.
 * Throws if any field name contains '{{' (placeholders may supply values, not names) or any string value has malformed placeholders.
 */
function validateJsonTemplate(parsedBody: unknown): void {
    const pending = [parsedBody];
    while (pending.length) {
        const value = pending.pop();
        if (typeof value === 'string') {
            assertWellFormedPlaceholders(value);
        } else if (Array.isArray(value)) {
            // Array items have no field names of their own, but they can contain objects with names to check.
            for (const child of value) {
                pending.push(child);
            }
        } else if (value && typeof value === 'object') {
            for (const [key, child] of Object.entries(value)) {
                if (key.includes('{{')) {
                    throw new Error(localize('azureInvoke.variableFieldName', 'Use variables in field values, not field names.'));
                }
                pending.push(child);
            }
        }
    }
}
