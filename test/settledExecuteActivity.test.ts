/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ActivityChildItem, ActivityChildType, AzureWizard, AzureWizardExecuteStep, UserCancelledError, createTestActionContext, parseError, type ActivityChildItemBase, type ExecuteActivity, type ExecuteActivityContext, type IActionContext } from '@microsoft/vscode-azext-utils';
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

    public createFailOutput() {
        return { item: new ActivityChildItem({ label: `${this.id} failed`, activityType: ActivityChildType.Fail, contextValue: 'fail', stepId: this.id }) };
    }
}

async function getChildLabels(state: ReturnType<ExecuteActivity['successState']>): Promise<string[]> {
    const children = await state.getChildren?.(undefined as never) as ActivityChildItemBase[];
    return children.map(child => String(child.label));
}

async function createContext(activities: ExecuteActivity[]): Promise<Context> {
    return Object.assign(await createTestActionContext(), {
        registerActivity: async (activity: unknown) => { activities.push(activity as ExecuteActivity); },
        suppressNotification: true,
        activityChildren: [],
    }) as Context;
}

suite('SettledExecuteActivity', () => {
    test('a finished create activity does not show a later deploy wizard\'s children', async () => {
        const activities: ExecuteActivity[] = [];
        const context = await createContext(activities);
        context.wizardActivity = SettledExecuteActivity;
        context.activityTitle = 'Create Function App';
        await new AzureWizard(context, { executeSteps: [new OutputStep('create')] }).execute();
        context.wizardActivity = undefined;

        const [createActivity] = activities;
        let labelsDuringDeploy: string[] = [];
        context.activityChildren?.push(new ActivityChildItem({ label: 'later activity', activityType: ActivityChildType.Progress, contextValue: 'progress' }));
        assert.deepStrictEqual(await getChildLabels(createActivity.successState()), ['create done']);
        context.activityChildren = [];
        context.activityTitle = 'Deploy to app';
        await new AzureWizard(context, {
            executeSteps: [new OutputStep('zipDeploy', async () => { labelsDuringDeploy = await getChildLabels(createActivity.successState()); })]
        }).execute();

        assert.deepStrictEqual(labelsDuringDeploy, ['create done']);
        assert.deepStrictEqual(await getChildLabels(createActivity.successState()), ['create done']);
        assert.deepStrictEqual(await getChildLabels(activities[1].successState()), ['zipDeploy done']);
    });

    test('shows live progress until the activity settles', async () => {
        const activities: ExecuteActivity[] = [];
        const context = await createContext(activities);
        context.wizardActivity = SettledExecuteActivity;
        let reportStarted: () => void = () => { throw new Error('Step did not start'); };
        let finishStep: () => void = () => { throw new Error('Step did not start'); };
        const started = new Promise<void>(resolve => { reportStarted = resolve; });
        const finish = new Promise<void>(resolve => { finishStep = resolve; });
        const execution = new AzureWizard(context, {
            executeSteps: [new OutputStep('create', async () => { reportStarted(); await finish; })]
        }).execute();

        await started;
        try {
            assert.deepStrictEqual(await getChildLabels(activities[0].progressState()), ['create running']);
        } finally {
            finishStep();
            await execution;
        }
        assert.deepStrictEqual(await getChildLabels(activities[0].successState()), ['create done']);
    });

    for (const [name, error] of [['failure', new Error('synthetic failure')], ['cancellation', new UserCancelledError()]] as const) {
        test(`retains ${name} children when the wizard context is reused`, async () => {
            const activities: ExecuteActivity[] = [];
            const context = await createContext(activities);
            context.wizardActivity = SettledExecuteActivity;
            await assert.rejects(
                new AzureWizard(context, { executeSteps: [new OutputStep('create', async () => { throw error; })] }).execute(),
                (actual: Error) => actual === error,
            );

            const activity = activities[0];
            const children = await getChildLabels(activity.errorState(parseError(error)));
            assert.strictEqual(children[0], 'create failed');
            context.activityChildren = [new ActivityChildItem({ label: 'later activity', activityType: ActivityChildType.Progress, contextValue: 'progress' })];
            assert.deepStrictEqual(await getChildLabels(activity.errorState(parseError(error))), children);
        });
    }
});
