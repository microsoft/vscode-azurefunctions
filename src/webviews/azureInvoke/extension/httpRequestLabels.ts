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
        dependencies: {
            title: localize('azureInvoke.dependencies', 'Dependencies'),
            hint: localize('azureInvoke.dependenciesHint', 'These requests run in order from top to bottom and must succeed before this one. Add a variable under a request to fill {{variable}} in the URL, headers, or body with a value from that request.'),
            reorder: localize('azureInvoke.reorderDependencies', 'Drag to change the run order, or press Up or Down'),
            addRequest: localize('azureInvoke.addDependency', 'Add a request to run first'),
            removeRequest: localize('azureInvoke.removeDependency', 'Remove request and its variables'),
            addVariable: localize('azureInvoke.addVariable', 'Add variable'),
            removeVariable: localize('azureInvoke.removeVariable', 'Remove variable'),
            name: localize('azureInvoke.variableName', 'Variable'),
            nameTooltip: localize('azureInvoke.variableNameTooltip', 'Use it as {{name}}. Inside JSON, "{{name}}" keeps the value\'s JSON type. {{guid}} needs no request. Every {{guid}} in one run gets the same new UUID.'),
            pointer: localize('azureInvoke.valueSelector', 'Request or response selector'),
            pointerTooltip: localize('azureInvoke.valueSelectorTooltip', 'Such as /body/id, /headers/location, /status, or /request/body/email. /request/body reads what that request sent, such as credentials it generated.'),
            selectSource: localize('azureInvoke.selectSource', 'Select a request'),
            search: localize('azureInvoke.searchDependencies', 'Add a request to run first...'),
            noResults: localize('azureInvoke.noMatchingRequests', 'No matching requests'),
            unavailable: localize('azureInvoke.unavailableSource', 'Unavailable request'),
            runChain: localize('azureInvoke.runChain', 'Run chain'),
            runChainTooltip: localize('azureInvoke.runChainTooltip', 'Rerun the dependencies, then send this request. They may create or change data again.'),
            sendTooltip: localize('azureInvoke.sendWithDependenciesTooltip', 'Send this request using the latest successful results of its dependencies.'),
        },
    };
}
