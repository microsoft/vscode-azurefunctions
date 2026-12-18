/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../localize';
import { type HttpRequestViewLabels } from '../shared/invocationEditorProtocol';

export function getHttpRequestViewLabels(): HttpRequestViewLabels {
    return {
        subtitle: localize('azureInvoke.subtitle', 'HTTP trigger'),
        method: localize('azureInvoke.method', 'Method'),
        url: localize('azureInvoke.url', 'Request URL'),
        send: localize('azureInvoke.send', 'Send'),
        sending: localize('azureInvoke.sending', 'Sending...'),
        cancel: localize('azureInvoke.cancel', 'Cancel'),
        params: localize('azureInvoke.params', 'Query parameters'),
        headers: localize('azureInvoke.headers', 'Headers'),
        body: localize('azureInvoke.body', 'Body'),
        name: localize('azureInvoke.name', 'Name'),
        value: localize('azureInvoke.value', 'Value'),
        add: localize('azureInvoke.addRow', 'Add row'),
        remove: localize('azureInvoke.removeRow', 'Remove row'),
        response: localize('azureInvoke.response', 'Response'),
        responsePlaceholder: localize('azureInvoke.responsePlaceholder', 'Send a request to see the response. Redirects are shown without following them.'),
        requestBody: localize('azureInvoke.requestBody', 'Request body'),
        requestOptions: localize('azureInvoke.requestOptions', 'Request options'),
        getBodyHint: localize('azureInvoke.getBodyHint', 'GET and HEAD requests require an empty body in Invoke. Switch methods to edit or clear a saved body.'),
        functionKeyHint: localize('azureInvoke.functionKeyHint', 'For Azure Functions endpoints that require a function key, add it as an x-functions-key header.'),
        rename: localize('azureInvoke.rename', 'Rename invocation'),
        save: localize('azureInvoke.save', 'Save'),
        saving: localize('azureInvoke.saving', 'Saving...'),
        saved: localize('azureInvoke.saved', 'Saved for this session'),
        unsaved: localize('azureInvoke.unsaved', 'Unsaved changes'),
        savedInvocationHint: localize('azureInvoke.savedInvocationHint', 'Using the saved invocation. Unsaved editor changes are not included.'),
        enabled: localize('azureInvoke.enabled', 'Enabled'),
    };
}
