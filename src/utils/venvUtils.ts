/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { AzExtFsExtra, parseError, type IParsedError } from '@microsoft/vscode-azext-utils';
import * as path from 'path';
import * as vscode from 'vscode';
import { pythonVenvSetting, requirementsFileName } from "../constants";
import { ext } from '../extensionVariables';
import { localize } from '../localize';
import { getWorkspaceSetting } from '../vsCodeConfig/settings';
import { cpUtils } from './cpUtils';

export namespace venvUtils {
    enum Terminal {
        bash,
        cmd,
        powerShell
    }

    export async function runPipInstallCommandIfPossible(projectPath: string, venvName?: string): Promise<void> {
        venvName ??= getWorkspaceSetting(pythonVenvSetting) || '.venv';

        const venvPath: string = path.join(projectPath, <string>venvName);
        if (!await AzExtFsExtra.pathExists(venvPath)) {
            return;
        }

        const requirementsPath: string = path.join(projectPath, requirementsFileName);
        if (await AzExtFsExtra.pathExists(requirementsPath)) {
            try {
                // Attempt to install packages so that users get Intellisense right away
                await runCommandInVenv(`pip install -r ${requirementsFileName}`, <string>venvName, projectPath);
            } catch (error) {
                const pError: IParsedError = parseError(error);
                ext.outputChannel.appendLog(pError.message);
                ext.outputChannel.appendLog(localize('pipInstallFailure', 'WARNING: Failed to install packages in your virtual environment. Run "pip install" manually instead.'));
            }
        }
    }

    /**
     * A virtual environment must be a folder inside the project, e.g. ".venv" or "envs/py311"
     */
    export function isValidVenvName(venvName: string): boolean {
        return /^[\w.-]+(?:[\\/][\w.-]+)*[\\/]?$/.test(venvName) && !venvName.split(/[\\/]/).includes('..');
    }

    export class InvalidVenvNameError extends Error {
        constructor() {
            super(localize('invalidVenvName', 'The setting "{0}.{1}" must be the relative path of a folder in your project, such as ".venv". Use only letters, numbers, ".", "_", "-", and path separators.', ext.prefix, pythonVenvSetting));
        }
    }

    export function validateVenvName(venvName: string): void {
        if (!isValidVenvName(venvName)) {
            throw new InvalidVenvNameError();
        }
    }

    /**
     * Returns a command line that activates the virtual environment and then runs `command` with `args`.
     * Activation has to run in the task's shell, after the shell's startup files have set PATH.
     */
    export function getVenvCommandLine(venvName: string, command: string, args: string[], platform: NodeJS.Platform = process.platform, shell: string = vscode.env.shell): string {
        validateVenvName(venvName);
        const terminal: Terminal = getTerminal(platform, shell);
        const commandLine: string = [quoteForShell(command, terminal, true), ...args.map(arg => quoteForShell(arg, terminal, false))].join(' ');
        return joinCommands(terminal, getVenvActivateCommand(venvName, terminal, platform), commandLine);
    }

    export function getVenvPythonPath(projectPath: string, venvName: string, platform: NodeJS.Platform = process.platform): string {
        const pathJoin = platform === 'win32' ? path.win32.join : path.posix.join;
        return pathJoin(projectPath, getVenvPath(venvName, platform === 'win32' ? 'python.exe' : 'python', platform, pathJoin));
    }

    export async function runCommandInVenv(command: string, venvName: string, folderPath: string): Promise<void> {
        validateVenvName(venvName);
        // child_process uses cmd or bash, not PowerShell
        const terminal: Terminal = process.platform === 'win32' ? Terminal.cmd : Terminal.bash;
        command = joinCommands(terminal, getVenvActivateCommand(venvName, terminal, process.platform), command);
        await cpUtils.executeCommandLine(ext.outputChannel, folderPath, command);
    }

    export async function venvExists(venvName: string, rootFolder: string): Promise<boolean> {
        if (!isValidVenvName(venvName)) {
            return false;
        }

        const venvPath: string = path.join(rootFolder, venvName);
        if (await AzExtFsExtra.pathExists(venvPath)) {
            if (await AzExtFsExtra.isDirectory(venvPath)) {
                const venvActivatePath: string = getVenvPath(venvName, 'activate', process.platform, path.join);
                if (await AzExtFsExtra.pathExists(path.join(rootFolder, venvActivatePath))) {
                    return true;
                }
            }
        }
        return false;
    }

    function getTerminal(platform: NodeJS.Platform, shell: string): Terminal {
        if (platform === 'win32') {
            if (/(powershell|pwsh)/i.test(shell)) {
                return Terminal.powerShell;
            } else if (/bash/i.test(shell)) {
                return Terminal.bash;
            } else {
                return Terminal.cmd;
            }
        } else {
            return Terminal.bash;
        }
    }

    function quoteForShell(value: string, terminal: Terminal, isCommand: boolean): string {
        if (/^[\w./\\:=@+,-]+$/.test(value)) {
            return value;
        }

        switch (terminal) {
            case Terminal.bash:
                return `'${value.replace(/'/g, `'\\''`)}'`;
            case Terminal.powerShell:
                // A quoted string is an expression in PowerShell, so it needs the call operator to run as a command
                return `${isCommand ? '& ' : ''}'${value.replace(/'/g, "''")}'`;
            default:
                return `"${value}"`;
        }
    }

    function getVenvActivateCommand(venvName: string, terminal: Terminal, platform: NodeJS.Platform): string {
        const venvActivatePath: string = getVenvPath(venvName, 'activate', platform, getPathJoin(terminal));
        switch (terminal) {
            case Terminal.bash:
                return `. ${venvActivatePath}`;
            default:
                return venvActivatePath;
        }
    }

    function getVenvPath(venvName: string, lastFs: string, platform: NodeJS.Platform, pathJoin: (...p: string[]) => string): string {
        const middleFs: string = platform === 'win32' ? 'Scripts' : 'bin';
        const paths: string[] = ['.', venvName, middleFs, lastFs];
        return pathJoin(...paths);
    }

    function getPathJoin(terminal: Terminal): (...p: string[]) => string {
        switch (terminal) {
            case Terminal.bash:
                return path.posix.join;
            default:
                return path.win32.join;
        }
    }

    function joinCommands(terminal: Terminal, ...commands: string[]): string {
        switch (terminal) {
            case Terminal.powerShell:
                return commands.join(' ; ');
            default:
                return commands.join(' && '); // bash and cmd
        }
    }
}
