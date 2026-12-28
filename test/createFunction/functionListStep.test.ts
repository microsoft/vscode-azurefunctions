/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createTestActionContext } from '@microsoft/vscode-azext-utils';
import * as assert from 'assert';
import { FunctionListStep } from '../../src/commands/createFunction/FunctionListStep';
import { type IFunctionWizardContext } from '../../src/commands/createFunction/IFunctionWizardContext';
import { ProjectLanguage } from '../../src/constants';
import { ext } from '../../src/extensionVariables';
import { FuncVersion } from '../../src/FuncVersion';
import { CentralTemplateProvider } from '../../src/templates/CentralTemplateProvider';
import { type FunctionTemplateBase } from '../../src/templates/IFunctionTemplate';
import { TemplateSchemaVersion } from '../../src/templates/TemplateProviderBase';

suite('SignalR template guidance', () => {
    let provider: CentralTemplateProvider;

    setup(() => { provider = new CentralTemplateProvider(); });
    teardown(() => provider.dispose());

    for (const isProjectWizard of [true, false]) {
        const flow = isProjectWizard ? 'Create New Project' : 'Create Function';
        for (const [language, id, httpId] of [
            [ProjectLanguage.PowerShell, 'SignalRConnectionInfoHttpTrigger-PowerShell', 'HttpTrigger-PowerShell'],
            [ProjectLanguage.CSharp, 'Azure.Function.CSharp.SignalR.2.x', 'Azure.Function.CSharp.HttpTrigger.2.x'],
            [ProjectLanguage.CSharp, 'Azure.Function.CSharp.Isolated.SignalR.3.x', 'Azure.Function.CSharp.Isolated.HttpTrigger.3.x'],
        ] as const) {
            test(`${flow} shows setup only for ${id} and preserves selection`, async () => {
                const http: FunctionTemplateBase = {
                    id: httpId, name: 'HTTP trigger', language,
                    isHttpTrigger: true, isTimerTrigger: false, isMcpTrigger: false,
                    templateSchemaVersion: TemplateSchemaVersion.v1,
                };
                const signalR = { ...http, id, name: 'SignalR negotiate' };
                provider.getFunctionTemplates = async () => [http, signalR];
                const context: IFunctionWizardContext = Object.assign(await createTestActionContext(), {
                    language, version: FuncVersion.v4, projectPath: 'test-project', workspacePath: 'test-project',
                    workspaceFolder: undefined, projectTemplateKey: undefined, activityChildren: [],
                    registerActivity: async () => assert.fail('Picking a template should not start project execution.'),
                });
                ext.templateProvider.registerActionVariable(provider, context);
                context.ui.showQuickPick = async picks => {
                    const items = await picks;
                    const selected = items.find(item => item.label === signalR.name);
                    const other = items.find(item => item.label === http.name);
                    assert.ok(selected);
                    assert.ok(selected.detail?.includes('AzureSignalRConnectionString'));
                    assert.ok(selected.detail.includes('local.settings.json'));
                    assert.ok(other);
                    assert.strictEqual(other.detail, undefined);
                    return selected;
                };

                const step = new FunctionListStep({ isProjectWizard, templateId: undefined, functionSettings: undefined });
                await step.prompt(context);
                assert.strictEqual(context.functionTemplate, signalR);
            });
        }
    }
});
