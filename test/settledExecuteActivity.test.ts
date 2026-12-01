/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ActivityChildItem, ActivityChildType, AzureWizard, AzureWizardExecuteStep, createTestActionContext, type ActivityChildItemBase, type ExecuteActivity, type ExecuteActivityContext, type IActionContext } from '@microsoft/vscode-azext-utils';
import * as assert from 'assert';
import { SettledExecuteActivity } from '../src/utils/activityUtils';

type Context = IActionContext & ExecuteActivityContext;

class OutputStep extends AzureWizardExecuteStep<Context> {
    public priority: number = 100;

    public constructor(public readonly id: string, private readonly _onExecute?: () => Promise<void>) {
        super();
    }

    public async execute(): Promise<void> {
        await this._onExecute?.();
    }

    public shouldExecute(): boolean {
        return true;
    }

    public createProgressOutput() {
        return { item: new ActivityChildItem({ label: `${this.id} running`, activityType: ActivityChildType.Progress, contextValue: 'progress', stepId: this.id }) };
    }

    public createSuccessOutput() {
        return { item: new ActivityChildItem({ label: `${this.id} done`, activityType: ActivityChildType.Success, contextValue: 'success', stepId: this.id }) };
    }
}

async function getChildLabels(activity: ExecuteActivity): Promise<string[]> {
    const children = await activity.successState().getChildren?.(undefined as never) as ActivityChildItemBase[];
    return children.map(child => String(child.label));
}

suite('SettledExecuteActivity', () => {
    test('a finished create activity does not show a later deploy wizard\'s children', async () => {
        const activities: ExecuteActivity[] = [];
        const context = Object.assign(await createTestActionContext(), {
            registerActivity: async (activity: unknown) => { activities.push(activity as ExecuteActivity); },
            suppressNotification: true,
            activityChildren: [],
        }) as Context;

        context.wizardActivity = SettledExecuteActivity;
        context.activityTitle = 'Create Function App';
        await new AzureWizard(context, { executeSteps: [new OutputStep('create')] }).execute();
        context.wizardActivity = undefined;

        const [createActivity] = activities;
        let labelsDuringDeploy: string[] = [];
        context.activityChildren = [];
        context.activityTitle = 'Deploy to app';
        await new AzureWizard(context, {
            executeSteps: [new OutputStep('zipDeploy', async () => { labelsDuringDeploy = await getChildLabels(createActivity); })]
        }).execute();

        assert.deepStrictEqual(labelsDuringDeploy, ['create done']);
        assert.deepStrictEqual(await getChildLabels(createActivity), ['create done']);
        assert.deepStrictEqual(await getChildLabels(activities[1]), ['zipDeploy done']);
    });
});
