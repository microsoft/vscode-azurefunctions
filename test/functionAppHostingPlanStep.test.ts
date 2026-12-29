/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Environment } from '@azure/ms-rest-azure-env';
import { createTestActionContext, UserCancelledError, type IAzureQuickPickItem } from '@microsoft/vscode-azext-utils';
import * as assert from 'assert';
import { allAvailableFunctionAppHostingPlans, FunctionAppHostingPlanStep } from '../src/commands/createFunctionApp/FunctionAppHostingPlanStep';
import { type IFunctionAppWizardContext } from '../src/commands/createFunctionApp/IFunctionAppWizardContext';
import './global.test';

suite('FunctionAppHostingPlanStep', () => {
    async function getOfferedLabels(environment: Environment): Promise<string[]> {
        let labels: string[] = [];
        const context = Object.assign(await createTestActionContext(), {
            environment,
            newSiteName: 'test-app',
            ui: {
                showQuickPick: async (picks: IAzureQuickPickItem<unknown>[]) => {
                    labels = picks.map(p => p.label);
                    throw new UserCancelledError();
                }
            }
        }) as unknown as IFunctionAppWizardContext;

        await assert.rejects(new FunctionAppHostingPlanStep(allAvailableFunctionAppHostingPlans).prompt(context), UserCancelledError);
        return labels;
    }

    test('offers Flex Consumption in the public cloud', async () => {
        assert.ok((await getOfferedLabels(Environment.AzureCloud)).includes('Flex Consumption'));
    });

    test('does not offer Flex Consumption in Azure China, which does not support it', async () => {
        assert.ok(!(await getOfferedLabels(Environment.ChinaCloud)).includes('Flex Consumption'));
    });
});
