/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { AzExtFsExtra } from '@microsoft/vscode-azext-utils';
import { composeArgs, withArg } from '@microsoft/vscode-processutils';
import * as assert from 'assert';
import * as path from 'path';
import { ext } from '../src/extensionVariables';
import { cpUtils } from '../src/utils/cpUtils';
import { venvUtils } from '../src/utils/venvUtils';
import { longRunningTestsEnabled, testFolderPath } from './global.test';

suite('venvUtils', () => {
    const venvName: string = '.venv';
    const testFolder: string = path.join(testFolderPath, 'venvUtils');

    suiteSetup(async function (this: Mocha.Context): Promise<void> {
        if (longRunningTestsEnabled) {
            this.timeout(60 * 1000);
            await AzExtFsExtra.ensureDir(testFolder);
            const pyAlias: string | undefined = await findPythonAlias();
            if (!pyAlias) {
                console.log('No Python installation found, skipping venvUtils tests');
                this.skip();
                return;
            }
            await cpUtils.executeCommand(ext.outputChannel, testFolder, pyAlias, composeArgs(withArg('-m', 'venv', venvName))());
        }
    });

    test('getVenvPythonPath returns an unquoted Windows executable path with spaces', () => {
        assert.strictEqual(venvUtils.getVenvPythonPath('C:\\project folder', 'custom environment', 'win32'),
            'C:\\project folder\\custom environment\\Scripts\\python.exe');
    });

    for (const platform of ['darwin', 'linux'] as const) {
        test(`getVenvPythonPath returns an unquoted ${platform} executable path with spaces`, () => {
            assert.strictEqual(venvUtils.getVenvPythonPath('/project folder', 'custom environment', platform),
                '/project folder/custom environment/bin/python');
        });
    }

    test('venvExists true', async function (this: Mocha.Context): Promise<void> {
        if (!longRunningTestsEnabled) {
            this.skip();
        }

        assert.equal(await venvUtils.venvExists(venvName, testFolder), true);
    });

    test('venvExists false', async () => {
        assert.equal(await venvUtils.venvExists('nonExistentPath', testFolder), false);

        const fileName: string = 'notAVenvFile';
        await AzExtFsExtra.ensureFile(path.join(testFolder, fileName));
        assert.equal(await venvUtils.venvExists(fileName, testFolder), false);

        const folderName: string = 'notAVenvFolder';
        await AzExtFsExtra.ensureDir(path.join(testFolder, folderName));
        assert.equal(await venvUtils.venvExists(folderName, testFolder), false);
    });

    test('runCommandInVenv', async function (this: Mocha.Context): Promise<void> {
        if (!longRunningTestsEnabled) {
            this.skip();
        }

        await venvUtils.runCommandInVenv('python --version', venvName, testFolder);
    });

    test('isValidVenvName accepts relative folder paths', () => {
        for (const name of ['.venv', 'venv', 'py-3.11_env', 'envs/py311', 'envs\\py311', '.venv/', './.venv']) {
            assert.strictEqual(venvUtils.isValidVenvName(name), true, name);
        }
    });

    test('isValidVenvName rejects other values', () => {
        for (const name of ['', '..', '../venv', 'envs/../../venv', '/opt/venv', '\\server\\venv', 'C:\\venv', 'my venv', 'venv;ls', 'venv && ls', '$(ls)', '`ls`', 'venv|ls', '%PATH%', '"venv"', 'venv\nls']) {
            assert.strictEqual(venvUtils.isValidVenvName(name), false, name);
        }
    });

    test('runCommandInVenv rejects an invalid venv name before running anything', async () => {
        await assert.rejects(venvUtils.runCommandInVenv('python --version', '$(ls)', testFolder), venvUtils.InvalidVenvNameError);
    });

    const hostStart: string[] = ['host', 'start'];

    for (const platform of ['darwin', 'linux'] as const) {
        test(`getVenvCommandLine on ${platform}`, () => {
            assert.strictEqual(venvUtils.getVenvCommandLine('.venv', 'func', hostStart, platform, '/bin/zsh'), '. .venv/bin/activate && func host start');
            assert.strictEqual(venvUtils.getVenvCommandLine('envs/py311', "/Users/me/it's tools/func", [...hostStart, '--port', '7072'], platform, '/bin/zsh'),
                ". envs/py311/bin/activate && '/Users/me/it'\\''s tools/func' host start --port 7072");
        });
    }

    test('getVenvCommandLine on Windows PowerShell', () => {
        for (const shell of ['C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', 'C:\\Program Files\\PowerShell\\7\\pwsh.exe']) {
            assert.strictEqual(venvUtils.getVenvCommandLine('.venv', 'func', hostStart, 'win32', shell), '.venv\\Scripts\\activate ; func host start');
            assert.strictEqual(venvUtils.getVenvCommandLine('.venv', "C:\\Program Files\\it's\\func.exe", hostStart, 'win32', shell),
                ".venv\\Scripts\\activate ; & 'C:\\Program Files\\it''s\\func.exe' host start");
        }
    });

    test('getVenvCommandLine on Windows cmd', () => {
        const shell: string = 'C:\\Windows\\System32\\cmd.exe';
        assert.strictEqual(venvUtils.getVenvCommandLine('.venv', 'func', hostStart, 'win32', shell), '.venv\\Scripts\\activate && func host start');
        assert.strictEqual(venvUtils.getVenvCommandLine('.venv', 'C:\\Program Files\\func\\func.exe', hostStart, 'win32', shell),
            '.venv\\Scripts\\activate && "C:\\Program Files\\func\\func.exe" host start');
    });

    test('getVenvCommandLine on Windows Git Bash', () => {
        assert.strictEqual(venvUtils.getVenvCommandLine('.venv', 'func', hostStart, 'win32', 'C:\\Program Files\\Git\\bin\\bash.exe'), '. .venv/Scripts/activate && func host start');
    });

    test('getVenvCommandLine rejects an invalid venv name', () => {
        assert.throws(() => venvUtils.getVenvCommandLine('$(ls)', 'func', hostStart, 'linux', '/bin/bash'), venvUtils.InvalidVenvNameError);
    });
});

async function findPythonAlias(): Promise<string | undefined> {
    const aliases = process.platform === 'win32' ? ['py', 'python', 'python3'] : ['python3', 'python'];
    for (const alias of aliases) {
        try {
            await cpUtils.executeCommand(undefined, undefined, alias, ['--version']);
            return alias;
        } catch {
            // try next alias
        }
    }
    return undefined;
}
