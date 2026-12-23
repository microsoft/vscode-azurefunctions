/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { runWithTestActionContext } from '@microsoft/vscode-azext-utils';
import * as assert from 'assert';
import * as vscode from 'vscode';
import { getFuncPortFromTaskOrProject, isFuncHostTask } from '../src/funcCoreTools/funcHostTask';

suite('funcHostTask', () => {
    function createTask(execution: vscode.ShellExecution): vscode.Task {
        return new vscode.Task({ type: 'func' }, vscode.TaskScope.Workspace, 'host start', 'func', execution);
    }

    test('isFuncHostTask recognizes a quoted func path after venv activation', () => {
        assert.strictEqual(isFuncHostTask(createTask(new vscode.ShellExecution(". .venv/bin/activate && '/Users/me/my tools/func' host start"))), true);
        assert.strictEqual(isFuncHostTask(createTask(new vscode.ShellExecution('.venv\\Scripts\\activate && "C:\\Program Files\\func\\func.exe" host start'))), true);
    });

    test('getFuncPortFromTaskOrProject reads the port from task args', async () => {
        await runWithTestActionContext('getFuncPort', async context => {
            const task: vscode.Task = createTask(new vscode.ShellExecution('func', ['host', 'start', '--port', '7072']));
            assert.strictEqual(await getFuncPortFromTaskOrProject(context, task, vscode.TaskScope.Workspace), '7072');

            const quotedTask: vscode.Task = createTask(new vscode.ShellExecution('func', ['host', 'start', { value: '-p', quoting: vscode.ShellQuoting.Strong }, '7073']));
            assert.strictEqual(await getFuncPortFromTaskOrProject(context, quotedTask, vscode.TaskScope.Workspace), '7073');
        });
    });
});
