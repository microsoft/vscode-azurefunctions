/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** Original text of unedited inputs that can't show it exactly, such as a value with a line break. */
const loadedText = new WeakMap<HTMLInputElement, string>();

/**
 * Fills `input` with saved text. Browsers drop line breaks from inputs, and outer spaces from URL inputs,
 * so the original is remembered until the user edits the field.
 */
export function loadText(input: HTMLInputElement, text: string): void {
    input.value = text;
    if (input.value !== text) {
        loadedText.set(input, text);
        input.addEventListener('input', () => loadedText.delete(input), { once: true });
    }
}

/**
 * Returns the input's text, or its original loaded text until the field is edited.
 */
export function readText(input: HTMLInputElement): string {
    return loadedText.get(input) ?? input.value;
}
