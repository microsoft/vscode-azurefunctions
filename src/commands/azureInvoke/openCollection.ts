/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { AzExtFsExtra, type IActionContext } from '@microsoft/vscode-azext-utils';
import * as vscode from 'vscode';
import { parseInvocationCollection } from '../../azureInvoke/collectionFile';
import { type HttpInvocation } from '../../azureInvoke/models/azInvokeHttpSchema';
import { ext } from '../../extensionVariables';
import { localize } from '../../localize';

/** Set while an Open Collection runs, from its file picker through its confirmation, so only one Open can replace the collection. */
let opening = false;

/**
 * Replaces the session collection with a collection file, after confirming when there's work to lose.
 * Only one Open runs at a time, so a slow Open can't replace a collection opened after it.
 */
export async function openCollection(context: IActionContext, uri?: unknown): Promise<void> {
    if (opening) {
        context.telemetry.properties.alreadyOpening = 'true';
        void vscode.window.showWarningMessage(localize('azureInvoke.collectionAlreadyOpening', 'A collection is already being opened.'));
        return;
    }

    opening = true;
    try {
        const collection = await openCollectionFile(context, uri instanceof vscode.Uri ? uri : undefined);

        // Check for work to lose only after the file is loaded, so a draft created while it loads isn't discarded without warning.
        if (ext.invocationCollection.list().length || ext.invocationEditorManager.size) {
            await context.ui.showWarningMessage(
                localize('azureInvoke.replaceCollection', 'Opening a collection replaces the current session collection and closes its request tabs. Unsaved edits and invocations not exported to a collection file will be lost.'),
                { modal: true, stepName: 'confirmOpenInvocationCollection' },
                { title: localize('azureInvoke.openCollectionConfirm', 'Open Collection') },
            );
        }

        ext.invocationEditorManager.closeAll();
        ext.chainInvocationRunner.clear();
        ext.invocationCollection.replaceAll(collection);
    } finally {
        opening = false;
    }
}

/** Reads and validates the selected file without modifying the current session. */
export async function openCollectionFile(context: IActionContext, source?: vscode.Uri): Promise<HttpInvocation[]> {
    const uri = source ?? (await context.ui.showOpenDialog({
        title: localize('azureInvoke.openCollection', 'Open Azure Invoke Collection'),
        canSelectFiles: true,
        canSelectFolders: false,
        canSelectMany: false,
        filters: { JSON: ['json'] },
    }))[0];
    context.valuesToMask.push(uri.fsPath, uri.toString());
    return parseInvocationCollection(await AzExtFsExtra.readFile(uri));
}
