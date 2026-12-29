/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { AzExtFsExtra, createTestActionContext } from '@microsoft/vscode-azext-utils';
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { getFuncPortFromTaskOrProject } from '../src/funcCoreTools/funcHostTask';

suite('getFuncPortFromTaskOrProject', () => {
    let projectPath: string;

    setup(async () => {
        projectPath = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'func-port-'));
    });

    teardown(async () => {
        await AzExtFsExtra.deleteResource(projectPath, { recursive: true, useTrash: false });
    });

    for (const [localHttpPort, expected] of [
        [7073, '7073'],
        ['8080', '8080'],
        ['7072; echo injected', '7071'],
        ['0', '7071'],
        ['65536', '7071'],
    ] as const) {
        test(`resolves LocalHttpPort ${JSON.stringify(localHttpPort)} to ${expected}`, async () => {
            await AzExtFsExtra.writeJSON(path.join(projectPath, 'local.settings.json'), { IsEncrypted: false, Host: { LocalHttpPort: localHttpPort } });
            assert.strictEqual(await getFuncPortFromTaskOrProject(await createTestActionContext(), undefined, projectPath), expected);
        });
    }
});
