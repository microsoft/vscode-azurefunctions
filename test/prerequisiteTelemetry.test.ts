/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createTestActionContext, initializeWorkflowTelemetry, registerOnActionStartHandler, registerTelemetryHandler, UserCancelledError, type IActionContext } from '@microsoft/vscode-azext-utils';
import * as assert from 'assert';
import { randomUUID } from 'crypto';
import { ext } from '../src/extensionVariables';
import { validateFuncCoreToolsInstalled } from '../src/funcCoreTools/validateFuncCoreToolsInstalled';
import { validateFuncCoreToolsIsLatest } from '../src/funcCoreTools/validateFuncCoreToolsIsLatest';
import { validateGoInstalled } from '../src/funcCoreTools/validateGoInstalled';
import { cpUtils } from '../src/utils/cpUtils';
import { runWithFuncSetting } from './runWithSetting';
import { runWithTelemetryContext } from './utils/runWithTelemetryContext';

suite('Workflow prerequisite telemetry', () => {
    let originalExecute: typeof cpUtils.executeCommand;
    let originalTryExecute: typeof cpUtils.tryExecuteCommand;

    setup(() => {
        originalExecute = cpUtils.executeCommand;
        originalTryExecute = cpUtils.tryExecuteCommand;
    });

    suite('Background Core Tools version check', () => {
        let originalExecute: typeof cpUtils.executeCommand;
        let originalCliPath: string;

        setup(() => {
            originalExecute = cpUtils.executeCommand;
            originalCliPath = ext.defaultFuncCliPath;
        });

        teardown(() => {
            cpUtils.executeCommand = originalExecute;
            ext.defaultFuncCliPath = originalCliPath;
        });

        async function runCheck(cliSetting?: string): Promise<IActionContext['telemetry']['properties']> {
            const checks: IActionContext[] = [];
            const telemetry = registerTelemetryHandler(context => {
                if (context.callbackId === 'azureFunctions.validateFuncCoreToolsIsLatest') {
                    checks.push(context);
                }
            });
            try {
                await runWithFuncSetting('funcCliPath', cliSetting, async () =>
                    runWithFuncSetting('showCoreToolsWarning', true, validateFuncCoreToolsIsLatest));
            } finally {
                telemetry.dispose();
            }
            assert.strictEqual(checks.length, 1);
            return checks[0].telemetry.properties;
        }

        test('skips an explicitly configured CLI without probing package managers', async () => {
            let probes = 0;
            cpUtils.executeCommand = async () => {
                probes++;
                throw new Error('Unexpected package manager probe');
            };

            const properties = await runCheck('node_modules/.bin/func');

            assert.strictEqual(probes, 0);
            assert.notStrictEqual(properties.result, 'Failed');
            assert.strictEqual(properties.versionCheckSkipped, 'customCliPath');
        });

        if (process.platform === 'win32') {
            test('skips when npm reports an installation but the default CLI cannot be resolved', async () => {
                ext.defaultFuncCliPath = `missing-func-${randomUUID()}`;
                cpUtils.executeCommand = async (...args) => args[2] === 'npm' ? '' : originalExecute(...args);

                const properties = await runCheck();

                assert.notStrictEqual(properties.result, 'Failed');
                assert.strictEqual(properties.versionCheckSkipped, 'executableNotFound');
            });
        }

        test('still records a failure when the resolved CLI fails its version probe', async () => {
            ext.defaultFuncCliPath = process.execPath;
            let versionProbes = 0;
            cpUtils.executeCommand = async (_channel, _cwd, command) => {
                if (command === 'npm') {
                    return '';
                }
                if (command === ext.defaultFuncCliPath) {
                    versionProbes++;
                }
                throw new Error('Test command failed');
            };

            const properties = await runCheck();

            assert.strictEqual(versionProbes, 1);
            assert.strictEqual(properties.result, 'Failed');
            assert.strictEqual(properties.versionCheckSkipped, undefined);
        });
    });

    teardown(() => {
        cpUtils.executeCommand = originalExecute;
        cpUtils.tryExecuteCommand = originalTryExecute;
    });

    for (const prerequisite of ['coreTools', 'go'] as const) {
        for (const installed of [false, true]) {
            test(`${prerequisite} ${installed ? 'available does not block' : 'unavailable remains blocked when its prompt is dismissed'}`, async () => {
                const context = await createTestActionContext();
                initializeWorkflowTelemetry(context, { workflow: 'deploy', command: 'deploy' });
                const children: IActionContext[] = [];
                const event = prerequisite === 'coreTools'
                    ? 'azureFunctions.validateFuncCoreToolsInstalled'
                    : 'azureFunctions.validateGoInstalled';
                const handler = registerOnActionStartHandler(inner => {
                    if (inner.callbackId === event) {
                        inner.ui.showWarningMessage = async () => { throw new UserCancelledError(); };
                    }
                });
                const telemetry = registerTelemetryHandler(inner => {
                    if (inner.callbackId === event) {
                        children.push(inner);
                    }
                });
                cpUtils.executeCommand = async () => {
                    if (!installed) {
                        throw new Error('test executable unavailable');
                    }
                    return '4.0.0';
                };
                cpUtils.tryExecuteCommand = async () => ({
                    code: installed ? 0 : 1,
                    cmdOutput: '',
                    cmdOutputIncludingStderr: '',
                    formattedCommandLine: 'go',
                });
                try {
                    await runWithFuncSetting('funcCliPath', undefined, async () =>
                        runWithFuncSetting(prerequisite === 'coreTools' ? 'validateFuncCoreTools' : 'validateGo', true, async () => {
                            const result = prerequisite === 'coreTools'
                                ? await validateFuncCoreToolsInstalled(context, 'test prerequisite')
                                : await validateGoInstalled(context);
                            assert.strictEqual(result, installed);
                        }));
                } finally {
                    handler.dispose();
                    telemetry.dispose();
                }
                await runWithTelemetryContext(context, async () => undefined);

                assert.strictEqual(children.length, 1);
                assert.strictEqual(children[0].telemetry.properties.workflowRunId, context.telemetry.properties.workflowRunId);
                assert.strictEqual(children[0].telemetry.properties.parentAttemptId, context.telemetry.properties.attemptId);
                assert.notStrictEqual(children[0].telemetry.properties.attemptId, context.telemetry.properties.attemptId);
                assert.strictEqual(children[0].telemetry.properties.isWorkflowRoot, 'false');
                if (installed) {
                    assert.notStrictEqual(context.telemetry.properties.outcome, 'blocked');
                    assert.strictEqual(context.telemetry.properties.failureCode, undefined);
                } else {
                    assert.strictEqual(children[0].telemetry.properties.result, 'Canceled');
                    assert.strictEqual(children[0].telemetry.properties.outcome, 'blocked');
                    assert.strictEqual(context.telemetry.properties.outcome, 'blocked');
                    assert.strictEqual(context.telemetry.properties.cancelReason, 'prerequisite');
                    assert.strictEqual(context.telemetry.properties.failureCode,
                        prerequisite === 'coreTools' ? 'coreToolsUnavailable' : 'goUnavailable');
                    assert.ok(!JSON.stringify(context.telemetry).includes('test executable'));
                }
            });
        }
    }
});
