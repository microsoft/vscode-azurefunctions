/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { AzExtFsExtra, createTestActionContext } from '@microsoft/vscode-azext-utils';
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Uri } from 'vscode';
import { workerRuntimeKey } from '../src/constants';
import { type TestApi } from '../src/testApi';
import { getTestApi } from './utils/testApiAccess';

const flexConsumptionRuntimeError: string = 'The following app setting (Site.SiteConfig.AppSettings.FUNCTIONS_WORKER_RUNTIME) for Flex Consumption sites is invalid. Please remove or rename it before retrying.';

suite('Upload Local Settings to a Flex Consumption app', () => {
    let projectPath: string;
    let uploadAppSettings: TestApi['commands']['uploadAppSettingsInternal'];

    suiteSetup(async () => {
        uploadAppSettings = (await getTestApi()).commands.uploadAppSettingsInternal;
    });

    setup(async () => {
        projectPath = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'flex-upload-'));
        await AzExtFsExtra.writeJSON(path.join(projectPath, 'host.json'), { version: '2.0' });
    });

    teardown(async () => {
        await AzExtFsExtra.deleteResource(projectPath, { recursive: true, useTrash: false });
    });

    async function writeLocalSettings(): Promise<string> {
        const settingsPath = path.join(projectPath, 'local.settings.json');
        await AzExtFsExtra.writeJSON(settingsPath, {
            IsEncrypted: false,
            Values: {
                [workerRuntimeKey]: 'node',
                Unrelated: 'fixture-value',
            },
        });
        return settingsPath;
    }

    test('retries without FUNCTIONS_WORKER_RUNTIME and leaves the local file unchanged', async () => {
        const settingsPath = await writeLocalSettings();
        const original = await fs.promises.readFile(settingsPath, 'utf8');
        const attempts: Array<Record<string, string>> = [];
        const client: Parameters<typeof uploadAppSettings>[1] = {
            fullName: 'fixture-flex-app',
            listApplicationSettings: async () => ({
                properties: {
                    Existing: 'remote-value',
                },
            }),
            updateApplicationSettings: async settings => {
                attempts.push({ ...settings.properties });
                if (attempts.length === 1) {
                    throw new Error(flexConsumptionRuntimeError);
                }
                return settings;
            },
        };

        await uploadAppSettings(await createTestActionContext(), client, {
            uri: Uri.file(projectPath), name: 'fixture-project', index: 0,
        });

        assert.deepStrictEqual(attempts, [
            {
                Existing: 'remote-value',
                [workerRuntimeKey]: 'node',
                Unrelated: 'fixture-value',
            },
            {
                Existing: 'remote-value',
                Unrelated: 'fixture-value',
            },
        ]);
        assert.strictEqual(await fs.promises.readFile(settingsPath, 'utf8'), original);
    });

    test('surfaces other errors without retrying', async () => {
        await writeLocalSettings();
        const attempts: Array<Record<string, string>> = [];
        const client: Parameters<typeof uploadAppSettings>[1] = {
            fullName: 'fixture-flex-app',
            listApplicationSettings: async () => ({ properties: {} }),
            updateApplicationSettings: async settings => {
                attempts.push({ ...settings.properties });
                throw new Error('Something else went wrong');
            },
        };

        await assert.rejects(
            uploadAppSettings(await createTestActionContext(), client, {
                uri: Uri.file(projectPath), name: 'fixture-project', index: 0,
            }),
            /Something else went wrong/,
        );
        assert.strictEqual(attempts.length, 1);
    });
});
