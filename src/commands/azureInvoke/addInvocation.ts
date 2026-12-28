/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { type IActionContext } from '@microsoft/vscode-azext-utils';
import { ext } from '../../extensionVariables';

/**
 * Opens an unsaved HTTP invocation in a new editor. HTTP is the only supported trigger, so there is nothing to pick.
 */
export async function addInvocation(_context: IActionContext): Promise<void> {
    ext.invocationEditorManager.open(ext.invocationCollection.createDraft(), false);
}
