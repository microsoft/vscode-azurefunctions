/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createScanner } from 'jsonc-parser';

/** Longest indented text to display. Indentation can make deeply nested JSON thousands of times larger than the response. */
const maxFormattedLength = 2_000_000;

/** Most lines to keep in one element. */
const maxLinesPerBlock = 500;

/**
 * Indents valid JSON for display. Other response text is returned unchanged, and so is JSON too large to display indented.
 */
export function formatResponseBody(body: string): string {
    try {
        JSON.parse(body);
    } catch (error) {
        if (error instanceof SyntaxError) {
            return body;
        }
        throw error;
    }
    return indentJson(body) ?? body;
}

/**
 * Splits text into blocks of whole lines, each to be displayed in its own element.
 * With a screen reader attached, the time to display one element grows with the square of its line count.
 */
export function splitIntoBlocks(text: string): string[] {
    const lines = text.split(/(?<=\n)/);
    const blocks: string[] = [];
    for (let start = 0; start < lines.length; start += maxLinesPerBlock) {
        blocks.push(lines.slice(start, start + maxLinesPerBlock).join(''));
    }
    return blocks;
}

/**
 * Indents valid JSON in one pass, or returns undefined once the result would exceed `maxFormattedLength`.
 * Changes whitespace only, preserving numeric precision and string escapes.
 */
function indentJson(json: string): string | undefined {
    const scanner = createScanner(json, true);
    const pieces: string[] = [];
    let length = 0;
    let depth = 0;
    let previous = '';

    scanner.scan();
    while (scanner.getTokenLength()) {
        const start = scanner.getTokenOffset();
        const token = json.slice(start, start + scanner.getTokenLength());
        const afterOpening = previous === '{' || previous === '[';
        const closing = token === '}' || token === ']';
        if (closing) {
            depth--;
        }

        // Empty objects and arrays stay on one line.
        const startsLine = closing ? !afterOpening : afterOpening || previous === ',';
        const separator = startsLine ? `\n${'  '.repeat(depth)}` : previous === ':' ? ' ' : '';
        length += separator.length + token.length;
        if (length > maxFormattedLength) {
            return undefined;
        }
        pieces.push(separator, token);

        if (token === '{' || token === '[') {
            depth++;
        }
        previous = token;
        scanner.scan();
    }
    return pieces.join('');
}
