/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localSettingsFileName } from '../../constants';
import { localize } from '../../localize';

export function getFunctionTemplateDetail(templateId: string): string | undefined {
    if (/^SignalRConnectionInfoHttpTrigger-/i.test(templateId) || /^Azure\.Function\.CSharp\.(?:Isolated\.)?SignalR\./i.test(templateId)) {
        return localize('signalRLocalSetup', 'For local runs, set {0} under Values in {1}.', 'AzureSignalRConnectionString', localSettingsFileName);
    }

    return undefined;
}
