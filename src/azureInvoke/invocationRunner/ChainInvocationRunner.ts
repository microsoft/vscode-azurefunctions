/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isUserCancelledError, UserCancelledError } from '@microsoft/vscode-azext-utils';
import * as vscode from 'vscode';
import { localize } from '../../localize';
import { copyInvocation, planInvocationChain } from '../httpInvocation';
import { type InvocationCollection } from '../InvocationCollection';
import { type AzInvokeHttpRunMessage, type AzInvokeHttpResponse } from '../models/azInvokeHttpRunModel';
import { getRequestDependencies, type HttpInvocation } from '../models/azInvokeHttpSchema';
import { resolveRequestBindings } from '../triggers/http/resolveRequestBindings';
import { assertLocalHttpRequest, isLocalHttpRequest } from '../triggers/http/sendHttpRequest';
import { validateRequestTemplate } from '../triggers/http/validateRequestTemplate';
import { getRequestErrorMessage, InvocationBlockedError, InvocationRunner } from './InvocationRunner';
import { type InvocationRunOptions } from './InvocationRunOptions';
import { InvocationRunState, type InvocationRunStatus } from './InvocationRunStatus';
import { RunState, type RunOutput } from './RunState';

/**
 * Runs saved invocations, optionally with their prerequisite chain, and records each one's latest run status.
 * Reuses a prerequisite's output only while its definition and inputs are unchanged. Never edits the collection.
 */
export class ChainInvocationRunner implements vscode.Disposable {
    /** Run state for the open collection. `clear()` replaces it with an empty one. */
    private state = new RunState();

    private readonly onDidChangeStatusEmitter = new vscode.EventEmitter<void>();
    public readonly onDidChangeStatus = this.onDidChangeStatusEmitter.event;

    public constructor(private readonly collection: InvocationCollection) { }

    /**
     * Returns the invocation's latest run status, or undefined if it has not run since the collection was opened.
     */
    public getStatus(id: string): InvocationRunStatus | undefined {
        return this.state.statuses.get(id);
    }

    /**
     * Returns the invocation's shared runner, creating it on first use.
     * Everything that watches or cancels an invocation gets the same runner, so it sees and can stop a run
     * no matter who started it.
     */
    public getInvocationRunner(id: string): InvocationRunner {
        return this.getRunner(this.state, id);
    }

    /**
     * Returns the invocation's runner in the given state, creating it on first use.
     */
    private getRunner(state: RunState, id: string): InvocationRunner {
        let runner = state.invocationRunners.get(id);
        if (!runner) {
            runner = new InvocationRunner();
            runner.onDidChange(message => this.updateStatus(state, id, message));
            state.invocationRunners.set(id, runner);
        }
        return runner;
    }

    /**
     * Sends `invocation` as given and returns its response. With `runDependencies`, first sends any
     * prerequisites from the collection; otherwise reuses their current results.
     */
    public async sendRequest(invocation: HttpInvocation, options: InvocationRunOptions = {}): Promise<AzInvokeHttpResponse> {
        const state = this.state;
        this.pruneOutputs(state);

        // ---- Accept or reject the run ----

        // Reject an overlapping run before changing anything, so it cannot erase the active run's outputs or status.
        if (state.reservedIds.has(invocation.id)) {
            throw createChainBusyError();
        }

        // planInvocationChain lists prerequisites in run order and always puts the target last.
        let runChain: HttpInvocation[];
        try {
            runChain = planInvocationChain(invocation, id => this.collection.get(id));
        } catch (error) {
            // The target can't run as defined, so this failure replaces its previous result.
            state.outputs.delete(invocation.id);
            this.getRunner(state, invocation.id).fail(getRequestErrorMessage(error));
            throw error;
        }
        const target = runChain[runChain.length - 1];
        const prerequisites = runChain.slice(0, -1);
        const executing = options.runDependencies ? runChain : [target];

        // Claim every request that will be sent, so an overlapping run cannot send any of them twice.
        if (executing.some(item => state.reservedIds.has(item.id))) {
            throw createChainBusyError();
        }
        for (const item of executing) {
            state.reservedIds.add(item.id);
        }

        // ---- Run the accepted chain ----

        // Used after a failure to mark requests that never started because something upstream failed.
        const attempted = new Set<string>();
        const failedPrerequisites = new Set<string>();

        /**
         * Checks every request this run will send, target first. A failure is reported on the request that failed.
         * A failed prerequisite blocks the target instead of failing it, since the target's own request is fine.
         */
        const preflight = (): void => {
            for (const item of options.runDependencies ? [target, ...prerequisites] : [target]) {
                try {
                    validateRequestTemplate(item.request);
                    assertLocalHttpRequest(item.request);
                } catch (error) {
                    if (item.id === target.id) {
                        throw error;
                    }
                    state.outputs.delete(item.id);
                    this.getRunner(state, item.id).fail(getRequestErrorMessage(error));
                    failedPrerequisites.add(item.id);
                    throw new InvocationBlockedError();
                }
            }
        };

        /**
         * Sends one request through its shared runner. When `prerequisites` are given, they run inside its
         * `prepare` step, so the target reports running first and cancelling the target's runner stops the whole chain.
         */
        const run = async (item: HttpInvocation, signal?: AbortSignal, prerequisites?: HttpInvocation[]): Promise<AzInvokeHttpResponse> => {
            attempted.add(item.id);
            // This attempt replaces the previous one, so its old output must not feed dependents, even if it fails early.
            state.outputs.delete(item.id);
            // Outputs bound into this request. Only their run IDs are cached, so superseded responses are not retained.
            let inputs = new Map<string, RunOutput>();
            let resolvedRequest = item.request;

            const runner = this.getRunner(state, item.id);
            const response = await runner.sendRequest(item.request, {
                signal,
                // Only the target comes from the caller. Prerequisites always come from the collection.
                saved: item.id === invocation.id ? options.saved : true,
                prepare: async signal => {

                    // 1. Target only: check every request before sending any of them. Runs here so a failure
                    // replaces the target's previous result, as any other failed attempt would.
                    if (item.id === target.id) {
                        preflight();
                    }

                    // 2. Run chain only; send each prerequisite in order and stop at the first failure.
                    for (const prerequisite of prerequisites ?? []) {
                        if (signal.aborted) {
                            throw new UserCancelledError('azureInvoke.request');
                        }

                        try {
                            const result = await run(prerequisite, signal);
                            if (!isSuccessStatus(result.status)) {
                                throw new InvocationBlockedError(localize('azureInvoke.prerequisiteFailed', 'A prerequisite returned a non-success status. The chain stopped before sending the dependent request.'));
                            }
                        } catch (error) {
                            // Cancellation stays cancellation. Any other failure blocks this request.
                            if (isUserCancelledError(error)) {
                                throw error;
                            }
                            failedPrerequisites.add(prerequisite.id);
                            throw error instanceof InvocationBlockedError ? error : new InvocationBlockedError();
                        }
                    }

                    // 3. Collect the current output of every prerequisite, including ordering-only ones.
                    const checked = new Map<string, RunOutput | undefined>();
                    inputs = new Map(getRequestDependencies(item.request).map(id => {
                        const output = this.getOutput(state, id, checked);
                        if (!output) {
                            throw createPrerequisiteNotRunError();
                        }
                        return [id, output];
                    }));

                    // 4. Fill the template's placeholders from those outputs. The saved template is never modified.
                    resolvedRequest = resolveRequestBindings(item.request, id => {
                        const output = inputs.get(id);
                        if (!output) {
                            throw createPrerequisiteNotRunError();
                        }
                        return output;
                    });

                    return resolvedRequest;
                },
            });

            // Cache a successful result for dependents and later Sends, unless the invocation was released while it ran.
            if (isSuccessStatus(response.status) && state.invocationRunners.get(item.id) === runner) {
                state.outputs.set(item.id, {
                    request: resolvedRequest,
                    response,
                    definition: JSON.stringify(item.request),
                    runId: ++state.lastRunId,
                    inputRunIds: new Map([...inputs].map(([sourceId, source]) => [sourceId, source.runId])),
                });
            }

            return response;
        };

        try {
            if (options.signal?.aborted) {
                throw new UserCancelledError('azureInvoke.request');
            }

            // Start with the target. With runDependencies, its prerequisites run inside its prepare step.
            return await run(target, options.signal, options.runDependencies ? prerequisites : undefined);
        } catch (error) {
            // Mark requests that never started because a prerequisite failed as blocked.
            // `executing` is in dependency order, so adding each one as we go also covers indirect dependents.
            if (error instanceof InvocationBlockedError) {
                for (const item of executing) {
                    if (!attempted.has(item.id) && getRequestDependencies(item.request).some(id => failedPrerequisites.has(id))) {
                        failedPrerequisites.add(item.id);
                        this.getRunner(state, item.id).block(error.message);
                    }
                }
            }
            throw error;
        } finally {
            for (const item of executing) {
                state.reservedIds.delete(item.id);
            }
        }
    }

    /**
     * Whether a full response may be returned to Copilot. True only when every request in the chain targets loopback,
     * including prerequisites whose earlier outputs would be reused rather than rerun.
     */
    public canShareResponseWithCopilot(invocation: HttpInvocation): boolean {
        return planInvocationChain(invocation, id => this.collection.get(id)).every(item => isLocalHttpRequest(item.request));
    }

    /**
     * Cancels the in-progress request for one invocation, or for every invocation when `id` is omitted.
     */
    public cancel(id?: string): void {
        for (const [key, runner] of this.state.invocationRunners) {
            if (!id || id === key) {
                runner.cancel();
            }
        }
    }

    /**
     * Cancels in-flight requests and starts over with empty run state.
     * Called when a different collection is opened, so run state never carries over.
     */
    public clear(): void {
        for (const runner of this.state.invocationRunners.values()) {
            runner.dispose();
        }
        this.state = new RunState();
        this.onDidChangeStatusEmitter.fire();
    }

    /**
     * Frees everything held for one invocation, such as when its draft closes: cancels its in-flight run,
     * disposes its runner, and forgets its output and status. Dependents that used its output become stale.
     */
    public release(id: string): void {
        const state = this.state;
        state.invocationRunners.get(id)?.dispose();
        state.invocationRunners.delete(id);
        state.outputs.delete(id);
        state.statuses.delete(id);
        this.pruneOutputs(state);
        this.onDidChangeStatusEmitter.fire();
    }

    /**
     * Drops cached outputs whose invocation is no longer in the collection, so removed requests keep no response bodies.
     */
    private pruneOutputs(state: RunState): void {
        for (const id of state.outputs.keys()) {
            if (!this.collection.get(id)) {
                state.outputs.delete(id);
            }
        }
    }

    public dispose(): void {
        this.clear();
        this.onDidChangeStatusEmitter.dispose();
    }

    /**
     * Converts a runner message into the invocation's status and notifies listeners.
     */
    private updateStatus(state: RunState, id: string, message: AzInvokeHttpRunMessage): void {
        // A new attempt records its start time, and the result that ends it keeps that time.
        // A result without a start, such as a blocked or invalid request, uses the current time.
        const previous = state.statuses.get(id);
        const lastRun = message.command !== 'requestStarted' && previous?.state === InvocationRunState.Running ? previous.lastRun : new Date();

        let status: InvocationRunStatus;
        switch (message.command) {
            case 'requestStarted':
                status = { state: InvocationRunState.Running, lastRun };
                break;
            case 'response': {
                // Any response completes the run, but only 2xx counts as success.
                const { status: statusCode, duration } = message.response;
                status = { state: isSuccessStatus(statusCode) ? InvocationRunState.Succeeded : InvocationRunState.Failed, lastRun, statusCode, duration };
                break;
            }
            case 'requestError':
                // No response: blocked before sending, cancelled, or failed during preparation or transport.
                status = { state: message.blocked ? InvocationRunState.Blocked : message.cancelled ? InvocationRunState.Cancelled : InvocationRunState.Failed, lastRun };
                break;
        }

        state.statuses.set(id, status);
        this.onDidChangeStatusEmitter.fire();
    }

    /**
     * Returns the invocation's cached output while it is still current, and deletes it once it is stale.
     * `checked` remembers each answer, so a prerequisite shared by many paths is checked once instead of once per path.
     * Share it only within one synchronous check. Outputs can change across an `await`.
     */
    private getOutput(state: RunState, id: string, checked = new Map<string, RunOutput | undefined>()): RunOutput | undefined {
        if (checked.has(id)) {
            return checked.get(id);
        }

        let output = state.outputs.get(id);
        const invocation = this.collection.get(id);

        if (
            // Never succeeded, or the invocation was removed from the collection.
            !output || !invocation ||
            // The saved template changed since this output was produced.
            output.definition !== JSON.stringify(copyInvocation(invocation).request) ||
            // A prerequisite was rerun or went stale. Compared by run ID, so a rerun invalidates dependents even if it returned the same data.
            [...output.inputRunIds].some(([sourceId, runId]) => this.getOutput(state, sourceId, checked)?.runId !== runId)
        ) {
            state.outputs.delete(id);
            output = undefined;
        }

        checked.set(id, output);
        return output;
    }
}

function isSuccessStatus(status: number): boolean {
    return status >= 200 && status < 300;
}

function createChainBusyError(): Error {
    return new Error(localize('azureInvoke.chainBusy', 'A request in this chain is already running. Wait or cancel it before starting another run.'));
}

function createPrerequisiteNotRunError(): InvocationBlockedError {
    return new InvocationBlockedError(localize('azureInvoke.prerequisiteNotRun', 'A prerequisite has no current successful result. Save and send it first, or use Run chain to execute prerequisites.'));
}
