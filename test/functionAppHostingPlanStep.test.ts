/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Environment } from '@azure/ms-rest-azure-env';
import { LocationListStep } from '@microsoft/vscode-azext-azureutils';
import { AzureWizard, createTestActionContext, UserCancelledError, type IAzureQuickPickItem, type ISubscriptionContext } from '@microsoft/vscode-azext-utils';
import * as assert from 'assert';
import { createCreateFunctionAppComponents } from '../src/commands/createFunctionApp/createCreateFunctionAppComponents';
import { allAvailableFunctionAppHostingPlans, FunctionAppHostingPlanStep } from '../src/commands/createFunctionApp/FunctionAppHostingPlanStep';
import { type IFunctionAppWizardContext } from '../src/commands/createFunctionApp/IFunctionAppWizardContext';
import { ProjectLanguage } from '../src/constants';
import { type ICreateFunctionAppContext } from '../src/tree/SubscriptionTreeItem';
import './global.test';

suite('FunctionAppHostingPlanStep', () => {
    const originalAddProviderForFiltering = LocationListStep.addProviderForFiltering;
    const originalSetLocationSubset = LocationListStep.setLocationSubset;
    let locationTasks: Promise<unknown>[] = [];

    setup(() => {
        locationTasks = [];
        // Keep the location lookups from reaching Azure; the tasks are settled in teardown
        LocationListStep.addProviderForFiltering = () => { /* no-op */ };
        // Handle the rejection right away so the failing offline lookup is never reported as unhandled
        LocationListStep.setLocationSubset = (_context, task) => { locationTasks.push(Promise.resolve(task).catch(() => undefined)); };
    });

    teardown(async () => {
        LocationListStep.addProviderForFiltering = originalAddProviderForFiltering;
        LocationListStep.setLocationSubset = originalSetLocationSubset;
        await Promise.allSettled(locationTasks);
    });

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

    async function getDefaultFlowPlan(environment: Environment): Promise<IFunctionAppWizardContext> {
        const context = Object.assign(await createTestActionContext(), {
            advancedCreation: false,
            newSiteName: 'test-app',
            // Any prompt in the default flow fails the test
            ui: {
                showQuickPick: async () => { throw new Error('The default flow unexpectedly prompted'); }
            }
        }) as unknown as ICreateFunctionAppContext;
        // Unreachable endpoint and failing credentials keep the Flex location request local
        const subscription = {
            environment: { ...environment, resourceManagerEndpointUrl: 'http://127.0.0.1:1' },
            subscriptionId: 'test-sub',
            credentials: { getToken: async () => { throw new Error('no credentials in tests'); } }
        } as unknown as ISubscriptionContext;
        const { wizardContext, promptSteps } = await createCreateFunctionAppComponents(context, subscription, ProjectLanguage.JavaScript);
        const planStep = promptSteps.find((s): s is FunctionAppHostingPlanStep => s instanceof FunctionAppHostingPlanStep);
        assert.ok(planStep);
        await new AzureWizard(wizardContext, { promptSteps: [planStep] }).prompt();
        return wizardContext;
    }

    test('default flow uses a Y1 Consumption plan in Azure China', async () => {
        const context = await getDefaultFlowPlan(Environment.ChinaCloud);
        assert.strictEqual(context.newPlanSku?.name, 'Y1');
        assert.ok(!context.useFlexConsumptionPlan);
    });

    test('default flow uses a Flex Consumption plan in the public cloud', async () => {
        const context = await getDefaultFlowPlan(Environment.AzureCloud);
        assert.strictEqual(context.newPlanSku?.name, 'FC1');
    });

    test('offers Flex Consumption in the public cloud', async () => {
        assert.ok((await getOfferedLabels(Environment.AzureCloud)).includes('Flex Consumption'));
    });

    test('does not offer Flex Consumption in Azure China, which does not support it', async () => {
        assert.ok(!(await getOfferedLabels(Environment.ChinaCloud)).includes('Flex Consumption'));
    });
});
