/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as path from 'path';
import { type DebugConfiguration, type TaskDefinition } from 'vscode';
import { func, hostStartCommand, hostStartTaskName, packCommand, packTaskName, remoteBuildSetting, type ProjectLanguage } from '../../../constants';
import { goDebugConfig } from '../../../debug/GoDebugProvider';
import { getFuncWatchProblemMatcher } from '../../../vsCodeConfig/settings';
import { type ITask } from '../../../vsCodeConfig/tasks';
import { type IProjectWizardContext } from '../../createNewProject/IProjectWizardContext';
import { InitVSCodeStepBase } from './InitVSCodeStepBase';
import { ensureGitIgnoreContents } from './PythonInitVSCodeStep';

export class GoInitVSCodeStep extends InitVSCodeStepBase {
    stepName: string = 'GoInitVSCodeStep';
    protected preDeployTask: string = packTaskName;

    protected async executeCore(context: IProjectWizardContext): Promise<void> {
        const zipFileName: string = path.basename(context.projectPath) + '.zip';
        this.setDeploySubpath(context, zipFileName);
        this.settings.push({ key: remoteBuildSetting, value: false });
        await ensureGitIgnoreContents(context.projectPath, [zipFileName]);
    }

    protected getTasks(language: ProjectLanguage): TaskDefinition[] {
        return [
            {
                type: func,
                label: hostStartTaskName,
                command: hostStartCommand,
                problemMatcher: getFuncWatchProblemMatcher(language),
                isBackground: true,
            },
            {
                type: func,
                label: packTaskName,
                command: packCommand,
            },
        ];
    }

    /**
     * Some Go templates ship a "shell" task with the same label as our "func" task. F5 finds the task by label, so only one can stay.
     */
    protected isConflictingTask(existingTask: ITask): boolean {
        return existingTask.label === hostStartTaskName && existingTask.type !== func;
    }

    protected getDebugConfiguration(): DebugConfiguration {
        return goDebugConfig;
    }

    protected getRecommendedExtensions(): string[] {
        return ['golang.go'];
    }
}
