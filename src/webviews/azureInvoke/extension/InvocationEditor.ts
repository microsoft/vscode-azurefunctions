/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { callWithTelemetryAndErrorHandling, type IActionContext } from '@microsoft/vscode-azext-utils';
import { WebviewController } from '@microsoft/vscode-azext-webview';
import * as path from 'path';
import * as vscode from 'vscode';
import { validateInvocation } from '../../../azureInvoke/httpInvocation';
import { getRequestErrorMessage } from '../../../azureInvoke/invocationRunner/InvocationRunner';
import { isValidInvocationName } from '../../../azureInvoke/models/collectionSchema';
import { type HttpInvocation } from '../../../azureInvoke/models/azInvokeHttpSchema';
import { localize } from '../../../localize';
import { type HttpRequestViewConfiguration, type HttpResponseMessage } from '../shared/invocationEditorProtocol';
import { getHttpRequestViewLabels } from './httpRequestLabels';

/**
 * The invocation editor tab, a webview with the request form.
 * The tab receives save as a callback, so it never owns the collection.
 */
export class InvocationEditor extends WebviewController<HttpRequestViewConfiguration> {
    /** Current name, which can change through Rename before it's saved. */
    private name: string;

    public constructor(
        context: vscode.ExtensionContext,
        private readonly invocation: HttpInvocation,
        saved: boolean,
        private readonly saveInvocation: (invocation: HttpInvocation) => void,
    ) {
        super(context, invocation.name, 'azureInvokeHttpRequest', {
            name: invocation.name,
            request: invocation.request,
            saved,
            labels: getHttpRequestViewLabels(),
        }, vscode.ViewColumn.Active, vscode.Uri.joinPath(context.extensionUri, 'resources', 'azure-functions.svg'), {
            distDir: path.join(context.extensionPath, 'dist', 'azureInvoke'),
            scriptFileName: 'views.js',
            styleFileName: 'views.css',
        });
        this.name = invocation.name;

        this.registerDisposable(this.panel.webview.onDidReceiveMessage((message: unknown) => void this.handleMessage(message)));
    }

    /**
     * Sends the configuration in the page's script string. Apostrophes are escaped because
     * `encodeURIComponent` leaves them as-is, and they would end that string early.
     */
    protected override getDocumentTemplate(webview?: vscode.Webview): string {
        const encoded = encodeURIComponent(JSON.stringify(this.configuration));
        return super.getDocumentTemplate(webview).replace(encoded, encoded.replace(/'/g, '%27'));
    }

    /**
     * Routes one message from the webview, with telemetry and error handling around it.
     */
    private async handleMessage(message: unknown): Promise<void> {
        const command = message && typeof message === 'object' && 'command' in message ? message.command : undefined;

        await callWithTelemetryAndErrorHandling(getCallbackId(command), async (context: IActionContext) => {
            // Rename prompts through VS Code, so VS Code shows its errors. Every other failure is shown inside the editor.
            context.errorHandling.suppressDisplay = command !== 'renameRequest';

            switch (command) {
                case 'ready':
                    context.telemetry.suppressAll = true;
                    return;
                case 'saveRequest':
                    return await this.onSaveRequest(message);
                case 'renameRequest':
                    return await this.rename(context);
                default:
                    throw new Error(localize('azureInvoke.invalidMessage', 'Invalid Azure Invoke request.'));
            }
        });
    }

    /**
     * Saves the form's request with the current name, and tells the webview whether it worked.
     */
    private async onSaveRequest(message: unknown): Promise<void> {
        try {
            if (!message || typeof message !== 'object' || !('request' in message)) {
                throw new Error(localize('azureInvoke.invalidMessage', 'Invalid Azure Invoke request.'));
            }

            const snapshot = { ...this.invocation, name: this.name, request: message.request };
            validateInvocation(snapshot);
            this.saveInvocation(snapshot);
            await this.postMessage({ command: 'requestSaved' });
        } catch (error) {
            await this.postMessage({ command: 'saveError', message: getRequestErrorMessage(error) });
            throw error;
        }
    }

    /**
     * Prompts for a new name and updates the tab title. The rename isn't saved until the next Save.
     */
    private async rename(context: IActionContext): Promise<void> {
        context.valuesToMask.push(this.name);
        const value = await context.ui.showInputBox({
            prompt: localize('azureInvoke.invocationName', 'Invocation name'),
            value: this.name,
            validateInput: name => isValidInvocationName(name) ? undefined :
                localize('azureInvoke.invalidName', 'Enter a name of 1 to 100 characters without line breaks.'),
        });
        context.valuesToMask.push(value);

        this.name = value.trim();
        this.panel.title = this.name;
        await this.postMessage({ command: 'renamed', name: this.name });
    }

    /**
     * Posts a message to the webview, unless the tab is already closed.
     */
    private async postMessage(message: HttpResponseMessage): Promise<void> {
        if (!this.isDisposed) {
            await this.panel.webview.postMessage(message);
        }
    }
}

/**
 * Returns the telemetry ID for a webview message. Rename and save get their own IDs, and everything else counts as a request.
 */
function getCallbackId(command: unknown): string {
    switch (command) {
        case 'renameRequest':
            return 'azureFunctions.azureInvoke.rename';
        case 'saveRequest':
            return 'azureFunctions.azureInvoke.save';
        default:
            return 'azureFunctions.azureInvoke.request';
    }
}
