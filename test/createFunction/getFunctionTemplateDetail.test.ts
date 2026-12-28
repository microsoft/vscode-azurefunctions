/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { getFunctionTemplateDetail } from '../../src/commands/createFunction/getFunctionTemplateDetail';

suite('Function template details', () => {
    for (const id of ['SignalRConnectionInfoHttpTrigger-PowerShell', 'Azure.Function.CSharp.SignalR.2.x', 'Azure.Function.CSharp.Isolated.SignalR.3.x']) {
        test(`shows the local SignalR setting for ${id}`, () => {
            const detail = getFunctionTemplateDetail(id);
            assert.ok(detail?.includes('AzureSignalRConnectionString'));
            assert.ok(detail?.includes('local.settings.json'));
        });
    }

    test('does not show SignalR setup for other triggers', () => {
        assert.strictEqual(getFunctionTemplateDetail('HttpTrigger-PowerShell'), undefined);
        assert.strictEqual(getFunctionTemplateDetail('Azure.Function.CSharp.Isolated.HttpTrigger.3.x'), undefined);
    });
});
