/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { type InvocationCollection } from '../../../azureInvoke/InvocationCollection';
import { type HttpInvocation } from '../../../azureInvoke/models/azInvokeHttpSchema';
import { InvocationEditor } from './InvocationEditor';

/**
 * The open invocation editor tabs, at most one per invocation.
 * Wires each tab's Save to the collection.
 */
export class InvocationEditorManager implements vscode.Disposable {
    /** Open tabs by invocation ID. */
    private readonly editors = new Map<string, InvocationEditor>();

    public constructor(
        private readonly context: vscode.ExtensionContext,
        private readonly collection: InvocationCollection,
    ) { }

    /**
     * Number of open tabs.
     */
    public get size(): number {
        return this.editors.size;
    }

    /**
     * Opens a tab for `invocation`, which may be a new draft or a saved invocation.
     * If the invocation already has a tab, brings that tab forward instead, keeping its unsaved edits.
     */
    public open(invocation: HttpInvocation, saved: boolean): InvocationEditor {
        const existing = this.editors.get(invocation.id);
        if (existing) {
            existing.revealToForeground(vscode.ViewColumn.Active);
            return existing;
        }

        const editor = new InvocationEditor(this.context, invocation, saved, snapshot => this.collection.save(snapshot));
        this.editors.set(invocation.id, editor);

        editor.onDisposed(() => this.editors.delete(invocation.id));

        return editor;
    }

    /**
     * Closes every open tab, for example before a different collection is opened.
     */
    public closeAll(): void {
        for (const editor of this.editors.values()) {
            editor.panel.dispose();
        }
    }

    public dispose(): void {
        this.closeAll();
    }
}
