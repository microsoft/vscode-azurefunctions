/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Shared by the extension and the editor webview bundle, so this file must stay browser-safe:
// no Node or vscode imports, and no imports of other src/azureInvoke files outside models/.

import { type z } from 'zod/mini';
import { azInvokeHttpFieldRowSchemaV1, httpInvocationSchemaV1, azInvokeHttpRequestSchemaV1, azInvokeHttpRequestBindingSchemaV1, httpSchemaVersionV1, savedHttpInvocationSchemaV1 } from './azInvokeHttpSchemaV1';

/*
 * The current saved HTTP invocation format. Code outside models/ imports from here, never from a versioned file.
 * Types are inferred from the current schemas, and the collection, file loader, editor, and MCP tools all check against them.
 *
 * HTTP schema version history, independent of the collection version:
 * - 1: `id`, `name`, optional `group`, and a `request` with method, URL, query, headers, body,
 *      optional `bindings`, and optional `dependsOn`.
 *
 * To move to a new version, add its versioned file, then point everything below at it.
 * See "Collection file versioning" in .github/instructions/azure-invoke.instructions.md.
 */

export {
    bindingNamePattern, httpMethods, httpTrigger, isRequestBindingName, isResultPointer,
    maxBindingSelectorLength, maxHttpDependencies, maxHttpEntries, maxRequestBodyBytes,
} from './azInvokeHttpSchemaV1';

export const azInvokeHttpFieldRowSchema = azInvokeHttpFieldRowSchemaV1;
export const azInvokeHttpRequestBindingSchema = azInvokeHttpRequestBindingSchemaV1;
export const azInvokeHttpRequestSchema = azInvokeHttpRequestSchemaV1;
export const httpInvocationSchema = httpInvocationSchemaV1;
export const currentHttpSchemaVersion = httpSchemaVersionV1;

export type AzInvokeHttpFieldRow = z.infer<typeof azInvokeHttpFieldRowSchema>;
export type AzInvokeHttpRequestBinding = z.infer<typeof azInvokeHttpRequestBindingSchema>;
/**
 * Invoke's request fields as saved and edited, or after linked values are filled in.
 * Not the transport request; `prepareAzInvokeHttpRequest` builds that from these fields.
 */
export type AzInvokeHttpRequest = z.infer<typeof azInvokeHttpRequestSchema>;
export type HttpInvocation = Readonly<z.infer<typeof httpInvocationSchema>>;
export type SavedHttpInvocation = z.infer<typeof savedHttpInvocationSchemaV1>;

/**
 * Checks shape and limits only. Doesn't check the body size, whether the URL can be sent, or whether linked invocations exist.
 */
export function isAzInvokeHttpRequest(value: unknown): value is AzInvokeHttpRequest {
    return azInvokeHttpRequestSchema.safeParse(value).success;
}

/**
 * Checks shape and limits only. Doesn't check the body size, or dependencies against the rest of the collection.
 */
export function isHttpInvocation(value: unknown): value is HttpInvocation {
    return httpInvocationSchema.safeParse(value).success;
}
/**
 * The chain planner needs one list of prerequisite IDs, in run order. `dependsOn` comes first and sets the order.
 * Binding sources missing from `dependsOn` still run, after the listed ones. The editor lists every prerequisite
 * in `dependsOn`, so the order users see on the Dependencies tab is the run order.
 *
 * @example
 * getRequestDependencies({
 *     dependsOn: ['ship-order'],
 *     bindings: [
 *         { name: 'email', sourceId: 'get-customer', pointer: '/body/email' },
 *         { name: 'name', sourceId: 'get-customer', pointer: '/body/name' },
 *     ],
 * }); // ['ship-order', 'get-customer']
 */
export function getRequestDependencies(request: Pick<AzInvokeHttpRequest, 'dependsOn' | 'bindings'>): string[] {
    return [...new Set([...(request.dependsOn ?? []), ...(request.bindings ?? []).map(binding => binding.sourceId)])];
}
