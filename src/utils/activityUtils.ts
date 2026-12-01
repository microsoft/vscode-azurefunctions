/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ExecuteActivity, type ActivityTask, type ExecuteActivityContext } from "@microsoft/vscode-azext-utils";
import { ext } from "../extensionVariables";
import { getWorkspaceSetting } from "../vsCodeConfig/settings";

/**
 * An activity that stops reading its wizard context once it settles.
 * Use when the same context is reused by a later wizard (e.g. create then deploy), so the finished
 * activity doesn't render the later wizard's children, such as a still-running progress item.
 */
export class SettledExecuteActivity extends ExecuteActivity {
    public constructor(context: ExecuteActivityContext, task: ActivityTask<void>) {
        let settled: ExecuteActivityContext | undefined;
        const view = new Proxy(context, {
            get: (target, property) => Reflect.get(settled ?? target, property) as unknown,
        });
        super(view, async (progress, token) => {
            try {
                await task(progress, token);
            } finally {
                settled = { ...context, activityChildren: context.activityChildren?.slice() };
            }
        });
    }
}

export async function createActivityContext(options?: { withChildren?: boolean }): Promise<ExecuteActivityContext> {
    return {
        registerActivity: async (activity) => ext.rgApi.registerActivity(activity),
        suppressNotification: await getWorkspaceSetting('suppressActivityNotifications', undefined, 'azureResourceGroups'),
        activityChildren: options?.withChildren ? [] : undefined,
    };
}
