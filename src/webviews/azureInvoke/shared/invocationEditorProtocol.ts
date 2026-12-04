/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { type AzInvokeHttpRequest } from '../../../azureInvoke/models/azInvokeHttpSchema';

/*
 * The contract between an invocation editor tab (InvocationEditor, in the extension) and its webview
 * (httpRequestView, in the browser bundle) - the messages each side sends, the initial configuration,
 * and the localized labels. Both sides compile against this file, so keep it browser-safe.
 */

/**
 * Messages from the webview to the extension.
 */
export type HttpRequestMessage =
    // The webview is listening.
    | { command: 'ready' }
    // Save the form's current request. The extension replies with `requestSaved` or `saveError`.
    | { command: 'saveRequest'; request: AzInvokeHttpRequest }
    // Ask the extension to prompt for a new name. It replies with `renamed`.
    | { command: 'renameRequest' };

/**
 * Messages from the extension to the webview.
 */
export type HttpResponseMessage =
    // The last `saveRequest` was stored.
    | { command: 'requestSaved' }
    // The last `saveRequest` failed. `message` is shown above the form.
    | { command: 'saveError'; message: string }
    // The invocation was renamed. The new name counts as unsaved until the next save.
    | { command: 'renamed'; name: string };

/**
 * Initial state embedded in the webview page. Later changes arrive as messages.
 */
export interface HttpRequestViewConfiguration {
    /**
     * Every user-visible string the webview shows.
     */
    labels: HttpRequestViewLabels;
    /**
     * Invocation name shown as the editor heading.
     */
    name: string;
    /**
     * Request the form starts with.
     */
    request: AzInvokeHttpRequest;
    /**
     * Whether the initial form matches an invocation already in the session collection. A new draft starts unsaved.
     */
    saved: boolean;
}

/**
 * Localized strings supplied by the extension, so the browser bundle needs no VS Code imports.
 * Grouped by the part of the editor that shows them.
 */
export interface HttpRequestViewLabels {
    // ---- Header ----
    /**
     * Small text next to the invocation name, naming the trigger type.
     */
    subtitle: string;
    /**
     * Tooltip and accessible name of the pencil button next to the name.
     */
    rename: string;
    save: string;
    /**
     * Save button text while a save is in flight.
     */
    saving: string;
    /**
     * Status text next to Save when the form matches the saved invocation.
     */
    saved: string;
    /**
     * Status text next to Save when the form has changes that aren't saved.
     */
    unsaved: string;

    // ---- Request bar ----
    /**
     * Accessible name of the method dropdown.
     */
    method: string;
    /**
     * Accessible name of the URL field.
     */
    url: string;
    /**
     * Hint under the request bar about passing a function key.
     */
    functionKeyHint: string;

    // ---- Tabs ----
    /**
     * Accessible name of the tab list.
     */
    requestOptions: string;
    /**
     * Query parameters tab title.
     */
    params: string;
    /**
     * Headers tab title.
     */
    headers: string;
    /**
     * Body tab title.
     */
    body: string;

    // ---- Query parameter and header rows ----
    /**
     * Placeholder and accessible name of a row's name field.
     */
    name: string;
    /**
     * Placeholder and accessible name of a row's value field.
     */
    value: string;
    /**
     * Accessible name of a row's checkbox, which controls whether the row is sent.
     */
    enabled: string;
    /**
     * Button under the rows that adds an empty row.
     */
    add: string;
    /**
     * Tooltip and accessible name of a row's × button.
     */
    remove: string;

    // ---- Body ----
    /**
     * Accessible name of the body text area.
     */
    requestBody: string;
    /**
     * Shown under the body when the method is GET or HEAD, which can't send one.
     */
    getBodyHint: string;
}
