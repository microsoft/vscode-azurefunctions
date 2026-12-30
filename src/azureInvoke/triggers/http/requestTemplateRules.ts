/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../localize';
import { bindingNamePattern, type AzInvokeHttpRequest } from '../../models/azInvokeHttpSchema';

// Matches placeholders (e.g. {{accountId}}) and captures the name inside the braces.
const placeholderSource = String.raw`\{\{(${bindingNamePattern})\}\}`;
export const placeholderPattern = new RegExp(placeholderSource, 'g');
export const exactPlaceholderPattern = new RegExp(`^${placeholderSource}$`);

/**
 * Rejects '{{' or '}}' left in a template after its valid placeholders are taken out, such as '{{id' or '{{id}} }}'.
 * Validation and send-time resolution both call this on the template, so braces supplied by a linked value are allowed.
 */
export function assertWellFormedPlaceholders(template: string): void {
    // Replace placeholders with a space so braces on either side are not joined into a new pair.
    if (/\{\{|\}\}/.test(template.replace(placeholderPattern, ' '))) {
        throw new Error(localize('azureInvoke.invalidVariable', 'Use response variables in the form {{name}}.'));
    }
}

// Match the scheme and authority (e.g. 'http://localhost:7071' from 'http://localhost:7071/api/accounts').
// Allow leading whitespace because URL parsing ignores it and saved URLs keep it.
export const httpAuthorityPattern = /^\s*https?:\/\/[^/?#]+/i;

export function shouldExpectJsonBody({ body, headers }: AzInvokeHttpRequest): boolean {
    const contentType = headers.find(header =>
        // Ignore unchecked headers because they will not be sent.
        header.enabled !== false &&
        // HTTP header names are case-insensitive.
        header.name.toLowerCase() === 'content-type'
    );
    // An explicit Content-Type decides.
    if (contentType) {
        return /json/i.test(contentType.value);
    }

    // Otherwise guess from a leading '[' or '{'. A leading '{{' is a placeholder, not a JSON object.
    return /^\s*(?:\[|\{(?!\{))/.test(body);
}
