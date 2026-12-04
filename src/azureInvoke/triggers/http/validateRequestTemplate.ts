/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../localize';
import { type AzInvokeHttpRequest } from '../../models/azInvokeHttpSchema';
import { prepareAzInvokeHttpRequest, validateRequestMethodAndBody } from './prepareAzInvokeHttpRequest';
import { httpAuthorityPattern } from './requestTemplateRules';
import { resolveRequestTemplate } from './resolveRequestBindings';

const placeholderStandInValue = 'value';

/**
 * Checks a request template before any prerequisites run. Resolves a copy with stand-in values using the same
 * resolver as sending, so a template that passes here fails later only because of the linked values themselves.
 * Returns nothing on success.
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

    const getStandInValue = (name: string): string => {
        if (!allowedPlaceholderNames.has(name)) {
            throw new Error(localize('azureInvoke.unknownVariable', 'A variable is not defined. Use {{guid}} for a generated UUID or add its source link in Dependencies before sending.'));
        }
        return placeholderStandInValue;
    };

    // The resolver fills field values but doesn't check field names. Disabled rows are not sent, so they are skipped.
    for (const field of [...request.headers, ...request.query]) {
        if (field.enabled !== false && field.name.includes('{{')) {
            throw new Error(localize('azureInvoke.variableFieldName', 'Use variables in field values, not field names.'));
        }
    }

    const { url } = prepareAzInvokeHttpRequest(resolveRequestTemplate(request, getStandInValue));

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
