/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { type IActionContext } from '@microsoft/vscode-azext-utils';
import { randomBytes } from 'crypto';
import { type CancellationToken } from 'vscode';
import { type ConnectorTriggerProjectMetadata } from '../../connectorTrigger/connectorTriggerProjectMetadata';
import { type UnreadableSourceFileHandler } from '../../connectorTrigger/connectorTriggerBindings';
import { localize } from '../../localize';
import { type ConnectorAzdAuthAccount } from './connectorTriggerAzdAuthServer';

export { type ConnectorTriggerProjectMetadata } from '../../connectorTrigger/connectorTriggerProjectMetadata';

/** Attempts to find an unused hex-suffixed name before setup gives up. */
export const connectorResourceNameSuffixAttempts = 5;

/** Returns baseName with a random hex suffix, used when another owner already has baseName. */
export function createSuffixedConnectorResourceName(baseName: string): string {
    return `${baseName}-${randomBytes(3).toString('hex')}`;
}

export function isSuffixedConnectorResourceName(name: string | undefined, baseName: string): name is string {
    return typeof name === 'string' &&
        name.length === baseName.length + 7 &&
        name.toLowerCase().startsWith(`${baseName.toLowerCase()}-`) &&
        /^[0-9a-f]{6}$/i.test(name.slice(baseName.length + 1));
}

export class ConnectorTriggerF5SetupError extends Error {
    public readonly code = 'connectorTriggerF5SetupFailed';

    public constructor(
        cause?: unknown,
        message = localize(
            'connectorTriggerF5SetupFailed',
            'Connector Trigger setup could not be completed. Check your Azure access and network connection, then retry debugging.',
        ),
    ) {
        super(message, { cause });
    }
}

export class ConnectorTriggerLocalSettingsChangedError extends Error {
    public constructor(
        public readonly changedNames: readonly string[],
        /** Current value of every expected setting; undefined when the setting is absent. */
        public readonly current: Readonly<Record<string, string | undefined>>,
    ) {
        super(localize(
            'connectorSettingsChangedSinceReview',
            'local.settings.json changed after Connector Trigger setup was reviewed.',
        ));
    }
}

export type ConnectorTriggerParameterValue =
    string |
    number |
    boolean |
    null |
    ConnectorTriggerParameterValue[] |
    { [key: string]: ConnectorTriggerParameterValue };

export interface ConnectorTriggerSetupTarget extends ConnectorTriggerProjectMetadata {
    subscription: {
        id: string;
        tenantId: string;
        /**
         * Azure Resources account the subscription was selected under. The same subscription can be
         * listed under several accounts; when set, only that account's live subscription is used.
         */
        accountId?: string;
        environment: {
            name: string;
            resourceManagerEndpointUrl: string;
        };
    };
    region: string;
}

/** The selected subscription identity, which is all that gateway reads and access-policy writes need. */
export type ConnectorTriggerSubscriptionScope = Pick<ConnectorTriggerSetupTarget, 'subscription'>;

/** Thrown by a setup session when the user picks a different event of a multi-event project before setup starts. */
export class ConnectorTriggerSetupEventSwitchError extends Error {
    public constructor(
        public readonly eventId: string,
        public readonly setupSession?: ConnectorTriggerSetupSession,
    ) {
        super('connectorTriggerSetupEventSwitch');
        this.name = 'ConnectorTriggerSetupEventSwitchError';
    }
}

export interface ConnectorTriggerSetupEventChoice {
    id: string;
    label: string;
    configured: boolean;
}

export interface ConnectorTriggerSetupEventSelection {
    choices: ConnectorTriggerSetupEventChoice[];
    selectedId: string;
    /** The event saved successfully immediately before opening this setup screen. */
    completedEventLabel?: string;
}

export interface ConnectorTriggerProjectMetadataStore {
    read(projectPath: string): Promise<ConnectorTriggerProjectMetadata | undefined>;
    /** Reads every authored event of a multi-event project. Optional; omitted stores provide no event associations. */
    readEvents?(projectPath: string): Promise<ConnectorTriggerProjectMetadata[]>;
}

export interface ConnectorTriggerBindingResolver {
    /** Without `onUnreadableSourceFile`, a source file that can't be read fails the search. */
    find(
        context: IActionContext,
        projectPath: string,
        onUnreadableSourceFile?: UnreadableSourceFileHandler,
    ): Promise<ConnectorTriggerLocalBinding[]>;
    /**
     * Resolves the actual Poll binding Connection prefix and TriggerConfigName setting reference
     * from project metadata. Implementations must not derive either key from Azure resource names.
     */
    resolve(
        context: IActionContext,
        projectPath: string,
        metadata: ConnectorTriggerProjectMetadata,
    ): Promise<ConnectorTriggerLocalBinding>;
}

export interface ConnectorTriggerLocalBinding {
    connectionSettingName: string;
    triggerConfigSettingName: string;
    functionName?: string;
}

export interface ConnectorTriggerNamespace {
    id: string;
    name: string;
    resourceGroupName: string;
    location: string;
    identity?: {
        principalId?: string;
        tenantId?: string;
    };
}

export interface ConnectorTriggerConnection {
    id: string;
    name: string;
    connectorId: string;
    status?: string;
    createdBy?: {
        objectId?: string;
        tenantId?: string;
    };
    /** Workspace identity recorded when setup created the connection, read back from the resource. */
    ownerWorkspaceId?: string;
}

/** Lets a gateway stop before each Azure mutation once the user cancels setup. */
export interface ConnectorTriggerMutationOptions {
    cancellationToken?: CancellationToken;
}

export interface ConnectorTriggerConnectionOptions extends ConnectorTriggerMutationOptions {
    /** Recorded on connections setup creates, so retries reuse them and never adopt another's. */
    ownerWorkspaceId: string;
}

export interface ConnectorTriggerConfigWriteOptions extends ConnectorTriggerMutationOptions {
    /** Set when setup found the name unused; the write must fail rather than replace a Trigger Config created meanwhile. */
    createOnly?: boolean;
}

export interface ConnectorTriggerConfig {
    id: string;
    name: string;
    state: string;
    /**
     * Persistent identity of the workspace that created the Trigger Config, read back from the
     * resource. Undefined when the resource carries no ownership marker.
     */
    ownerWorkspaceId?: string;
    /** Connection the Trigger Config polls through. */
    connectionName?: string;
    pollingEndpoints: {
        receiveUri: string;
        acknowledgeUri?: string;
        hasMessagesUri?: string;
        approximateQueueDepthUri?: string;
    };
}

export type ConnectorTriggerNamespacePlan =
    | {
        kind: 'existing';
        namespace: ConnectorTriggerNamespace;
    }
    | {
        kind: 'create';
        resourceGroupName: string;
        namespaceName: string;
    };

export type ConnectorTriggerConnectionPlan =
    | {
        kind: 'existing';
        connection: ConnectorTriggerConnection;
    }
    | {
        kind: 'create';
        connectionName: string;
    };

export interface ConnectorTriggerGateway {
    /**
     * The selected environment fields are transient identity metadata. Implementations must resolve
     * the subscription through the current authenticated Azure account and use that live context.
     */
    listNamespaces(context: IActionContext, target: ConnectorTriggerSetupTarget): Promise<ConnectorTriggerNamespace[]>;
    /**
     * Returns a provisioned namespace. A create plan reuses a namespace created concurrently only
     * when creation reported a conflict.
     */
    ensureNamespace(
        context: IActionContext,
        target: ConnectorTriggerSetupTarget,
        plan: ConnectorTriggerNamespacePlan,
        options?: ConnectorTriggerMutationOptions,
    ): Promise<ConnectorTriggerNamespace>;
    /**
     * Rejects connectors whose required authentication settings setup cannot collect. Setup calls
     * this for a new connection before creating any resource group, namespace or connection.
     */
    assertConnectorConnectionCreatable(
        context: IActionContext,
        target: ConnectorTriggerSetupTarget,
        options?: ConnectorTriggerMutationOptions,
    ): Promise<void>;
    listConnections(
        context: IActionContext,
        target: ConnectorTriggerSetupTarget,
        namespace: ConnectorTriggerNamespace,
    ): Promise<ConnectorTriggerConnection[]>;
    /**
     * For a create plan, reuses a connection with the planned name only when this workspace owns
     * it. When another connection already has that name, creates one whose name adds a random hex
     * suffix (reusing a suffixed connection this workspace already owns). Rejects connectors whose
     * required authentication settings setup cannot collect before creating anything.
     */
    ensureConnection(
        context: IActionContext,
        target: ConnectorTriggerSetupTarget,
        namespace: ConnectorTriggerNamespace,
        plan: ConnectorTriggerConnectionPlan,
        options: ConnectorTriggerConnectionOptions,
    ): Promise<ConnectorTriggerConnection>;
    getConnection(
        context: IActionContext,
        target: ConnectorTriggerSetupTarget,
        namespace: ConnectorTriggerNamespace,
        connection: ConnectorTriggerConnection,
    ): Promise<ConnectorTriggerConnection>;
    /**
     * Uses the portal origin from the live resolved subscription environment as the consent
     * redirect, falling back only to the repository-standard public-cloud portal.
     */
    getConsentLink(
        context: IActionContext,
        target: ConnectorTriggerSetupTarget,
        namespace: ConnectorTriggerNamespace,
        connection: ConnectorTriggerConnection,
    ): Promise<string>;
    dynamicInvoke(
        context: IActionContext,
        target: ConnectorTriggerSetupTarget,
        namespace: ConnectorTriggerNamespace,
        connection: ConnectorTriggerConnection,
        request: ConnectorTriggerDynamicInvokeRequest,
    ): Promise<unknown>;
    /**
     * Returns the Microsoft Entra principal that the local Functions host authenticates as when it
     * polls this connection, or undefined when that principal cannot be determined.
     *
     * The Connector extension builds its credential with Microsoft.Extensions.Azure
     * `AzureComponentFactory.CreateTokenCredential` for the `hostCredential.connectionSettingName`
     * section and requests `https://apihub.azure.com/.default`. When
     * `hostCredential.connectionSettings` is empty, the factory falls back to the host's
     * DefaultAzureCredential: Environment, Workload Identity, Managed Identity, Visual Studio,
     * Visual Studio Code, Azure CLI, Azure PowerShell, then Azure Developer CLI, honoring
     * AZURE_TOKEN_CREDENTIALS. Implementations must evaluate that same credential in the
     * environment described by `hostCredential.launch`, with `hostCredential.environment` applied
     * for variables the launch environment does not set, and return the token's oid and tid claims.
     * A verifiedTask observation supplies those claims from a fresh probe inside the host task;
     * validate its credential kind and tenant rather than acquiring another token outside the task.
     *
     * For task launches, setup requires an AzureCliCredential pin (writing it when unset) and uses
     * Azure CLI in the effective task environment. This policy does not prove equivalence after
     * shell profiles change the CLI login or AZURE_CONFIG_DIR. When
     * `hostCredential.useVisualStudioCodeCredential` is set, the standard host task instead receives
     * AZD_AUTH_ENDPOINT/AZD_AUTH_KEY (and AZURE_TOKEN_CREDENTIALS=AzureDeveloperCliCredential when
     * unset), so the host's AzureDeveloperCliCredential returns tokens of the selected Azure Resources
     * account; implementations return that account's principal.
     *
     * Implementations must throw ConnectorTriggerF5SetupError, rather than return a principal, when
     * the launch environment is unknown, the task credential pin conflicts, or when
     * `hostCredential.conflictingSettingNames` or the launch environment define a section the host
     * reads instead of the `<connectionSettingName>__<key>` settings.
     *
     * Do not substitute the account selected in VS Code or the connection creator for that
     * evaluation; either can differ from the principal the chain resolves (for example, after
     * `az login` as another user in a dev container).
     */
    getPollingPrincipal(
        context: IActionContext,
        target: ConnectorTriggerSetupTarget,
        hostCredential: ConnectorTriggerHostCredentialConfiguration,
    ): Promise<ConnectorTriggerPrincipal | undefined>;
    /**
     * Creates or updates only the named policies. Policy names are principal-specific; an existing
     * policy with a requested name may be updated only when it grants the same principal, and other
     * policies on the connection must never be deleted or replaced.
     */
    ensureConnectionAccessPolicies(
        context: IActionContext,
        target: ConnectorTriggerSetupTarget,
        namespace: ConnectorTriggerNamespace,
        connection: ConnectorTriggerConnection,
        policies: readonly ConnectorTriggerConnectionAccessPolicy[],
        options?: ConnectorTriggerMutationOptions,
    ): Promise<void>;
    /**
     * Returns the Trigger Config with the given name, including its ownership marker, or undefined
     * when it does not exist.
     */
    getTriggerConfig(
        context: IActionContext,
        target: ConnectorTriggerSetupTarget,
        namespace: ConnectorTriggerNamespace,
        triggerConfigName: string,
    ): Promise<ConnectorTriggerConfig | undefined>;
    /**
     * Creates or updates an enabled Poll Trigger Config without notificationDetails. The returned
     * model must include service-generated pollingEndpoints, using a GET fallback when PUT omits it.
     * Implementations must persist request.ownerWorkspaceId on the resource so getTriggerConfig can
     * return it as the ownership marker.
     */
    createOrUpdateTriggerConfig(
        context: IActionContext,
        request: ConnectorTriggerConfigRequest,
        options?: ConnectorTriggerConfigWriteOptions,
    ): Promise<ConnectorTriggerConfig>;
}

export interface ConnectorTriggerPrincipal {
    objectId: string;
    tenantId: string;
}

/**
 * Credential configuration the local Functions host will see for a Connector connection. Values
 * can be secrets: never log them or include them in telemetry or errors.
 */
export interface ConnectorTriggerHostCredentialConfiguration {
    connectionSettingName: string;
    /** The standard host task receives Azure Resources tokens through the azd external authentication server. */
    useVisualStudioCodeCredential?: boolean;
    /**
     * Microsoft.Extensions.Azure credential keys set as `<connectionSettingName>__<key>`, keyed by
     * `<key>` (for example credential, clientId or tenantId). Launch environment values take
     * precedence over local.settings.json Values, matching Core Tools.
     */
    connectionSettings: Readonly<Record<string, string>>;
    /**
     * Credential-related variables (AZURE_*, managed identity endpoints and the home and path
     * variables Azure CLI reads) that local.settings.json Values add to the host process
     * environment. Variables already set in the launch environment are not included.
     */
    environment: Readonly<Record<string, string>>;
    /**
     * Names of local.settings.json Values and ConnectionStrings entries that the WebJobs host reads
     * for this connection instead of, or in addition to, the `<connectionSettingName>__<key>`
     * settings, such as `AzureWebJobs<connectionSettingName>__clientId`,
     * `ConnectionStrings:<connectionSettingName>` or `<connectionSettingName>:clientId`.
     */
    conflictingSettingNames: readonly string[];
    /** How the local Functions host will be launched, or undefined when that is not known. */
    launch: ConnectorTriggerHostLaunch | undefined;
}

/**
 * How the local Functions host process will be started, which determines the environment its
 * credential reads. Values can be secrets: never log them or include them in telemetry or errors.
 */
export type ConnectorTriggerTaskCredentialKind = 'connectionSettings' | 'environmentCredential' | 'azureCli';

export type ConnectorTriggerHostLaunch =
    | {
        /**
         * A fresh credential probe ran in the same continuous task execution context as host startup,
         * using the host's credential construction. The launcher must preserve that environment and
         * block host startup until setup succeeds. A separate dependsOn/pre-launch task does not
         * qualify. Never persist or reuse this observation on a later launch.
         */
        kind: 'verifiedTask';
        /** Effective environment observed by the probe, not the extension's process environment. */
        environment: Readonly<Record<string, string>>;
        principal: ConnectorTriggerPrincipal;
        credentialKind: ConnectorTriggerTaskCredentialKind;
    }
    | {
        /**
         * The launcher starts Core Tools directly, without a shell, terminal or task, with exactly
         * this process environment. Setup evaluates the host credential in that environment.
         */
        kind: 'exactEnvironment';
        environment: Readonly<Record<string, string>>;
    }
    | {
        /**
         * The host is started by an existing VS Code task. Predebug setup can opt standard Functions
         * tasks into VS Code credentials; explicit credentials keep their existing behavior.
         * Shell profiles can still change this effective process + terminal + task environment.
         */
        kind: 'task';
        execution: 'shell' | 'process' | 'custom';
        /** The existing Functions task provider owns the Core Tools invocation, with no script-root override. */
        standardFunctionsTask?: true;
        environment: Readonly<Record<string, string>>;
        /** Original layers, before merging, so a later layer cannot hide a conflicting pin. */
        environmentLayers?: readonly Readonly<Record<string, string | null | undefined>>[];
    };

export interface ConnectorTriggerConnectionAccessPolicy {
    name: string;
    principal: {
        type: 'ActiveDirectory';
        identity: ConnectorTriggerPrincipal;
    };
}

export interface ConnectorTriggerDynamicInvokeRequest {
    request: {
        method: 'DELETE' | 'GET' | 'HEAD' | 'OPTIONS' | 'PATCH' | 'POST' | 'PUT';
        path: string;
        queries?: Record<string, string>;
        headers?: Record<string, string>;
        body?: ConnectorTriggerParameterValue;
    };
}

export interface ConnectorTriggerConfigRequest {
    target: ConnectorTriggerSetupTarget;
    namespace: ConnectorTriggerNamespace;
    connection: ConnectorTriggerConnection;
    triggerConfigName: string;
    ownerWorkspaceId: string;
    deliveryMode: 'Poll';
    state: 'Enabled';
    type: 'NotSpecified';
    parameters: ConnectorTriggerOperationParameter[];
}

export interface ConnectorTriggerOperationParameter {
    name: string;
    value: ConnectorTriggerParameterValue;
}

export type ConnectorTriggerInputType = 'array' | 'boolean' | 'integer' | 'number' | 'object' | 'string';
export type ConnectorTriggerInputVisibility = 'advanced' | 'default' | 'hidden' | 'important';

export interface ConnectorTriggerInputOption {
    label: string;
    value: ConnectorTriggerParameterValue;
    hasChildren?: boolean;
    selectable?: boolean;
    metadata?: unknown;
}

export interface ConnectorTriggerDynamicInput {
    kind: 'schema' | 'tree' | 'values';
    dependsOn?: string[];
    metadata: unknown;
}

export interface ConnectorTriggerInputDefinition {
    name: string;
    label: string;
    description?: string;
    type: ConnectorTriggerInputType;
    required: boolean;
    visibility?: ConnectorTriggerInputVisibility;
    sensitive?: boolean;
    allowMultiple?: boolean;
    defaultValue?: ConnectorTriggerParameterValue;
    options?: ConnectorTriggerInputOption[];
    dynamic?: ConnectorTriggerDynamicInput;
    metadata?: unknown;
}

export interface ConnectorTriggerOperationDefinition {
    inputs: ConnectorTriggerInputDefinition[];
    label?: string;
    connectorLabel?: string;
    metadata?: unknown;
}

export interface ConnectorTriggerDynamicResolution {
    inputs?: ConnectorTriggerInputDefinition[];
    options?: ConnectorTriggerInputOption[];
}

export interface ConnectorTriggerOperationResolver {
    resolveOperation(
        context: IActionContext,
        request: ConnectorTriggerOperationResolutionRequest,
    ): Promise<ConnectorTriggerOperationDefinition>;
    resolveDynamicInput(
        context: IActionContext,
        request: ConnectorTriggerDynamicResolutionRequest,
    ): Promise<ConnectorTriggerDynamicResolution>;
    serializeParameters(
        operation: ConnectorTriggerOperationDefinition,
        inputs: readonly ConnectorTriggerInputDefinition[],
        values: Readonly<Record<string, ConnectorTriggerParameterValue>>,
    ): ConnectorTriggerOperationParameter[];
}

export interface ConnectorTriggerSwaggerProvider {
    getSwagger(
        context: IActionContext,
        request: ConnectorTriggerOperationResolutionRequest,
    ): Promise<unknown>;
}

export interface ConnectorTriggerOperationResolutionRequest {
    target: ConnectorTriggerSetupTarget;
    namespace: ConnectorTriggerNamespace;
    connection: ConnectorTriggerConnection;
}

export interface ConnectorTriggerDynamicResolutionRequest extends ConnectorTriggerOperationResolutionRequest {
    operation: ConnectorTriggerOperationDefinition;
    input: ConnectorTriggerInputDefinition;
    values: Readonly<Record<string, ConnectorTriggerParameterValue>>;
    parent?: ConnectorTriggerInputOption;
}

export interface ConnectorTriggerParameterRequest extends ConnectorTriggerOperationResolutionRequest {
    operation: ConnectorTriggerOperationDefinition;
}

export interface ConnectorTriggerSetupPlan {
    target: ConnectorTriggerSetupTarget;
    namespace: ConnectorTriggerNamespacePlan;
    connection: ConnectorTriggerConnectionPlan;
    triggerConfigName: string;
    localSettings: {
        name: string;
        exists: boolean;
        environmentOverride: boolean;
        purpose: 'pollingEndpoint' | 'triggerConfig' | 'tenant';
    }[];
}

export interface ConnectorTriggerSharedConnection {
    scope: ConnectorTriggerSetupScope;
    namespaceId: string;
}

/**
 * The actual connection a completed event setup used. Later events for the same connector default to
 * it only in the same subscription, account, tenant, cloud, region and Connector Namespace.
 */
export interface ConnectorTriggerReusableConnection {
    scope: ConnectorTriggerSetupScope;
    namespaceId: string;
    connectorId: string;
    connectionId: string;
}

export interface ConnectorTriggerSetupResult {
    sharedConnection: ConnectorTriggerSharedConnection;
    connection: ConnectorTriggerReusableConnection;
    /** Present when a multi-event F5 flow keeps its setup panel open for the next event. */
    setupSession?: ConnectorTriggerSetupSession;
}

export interface ConnectorTriggerConfiguredSharedEvent {
    pollingEndpoint: string;
    triggerConfigName: string;
    triggerConfigSettingName: string;
    triggerConfigFromEnvironment: boolean;
}

export interface ConnectorTriggerResourceNames {
    resourceGroupName: string;
    namespaceName: string;
    connectionName: string;
    triggerConfigName: string;
}

export interface ConnectorTriggerSetupRequest {
    metadata?: ConnectorTriggerProjectMetadata;
    projectPath: string;
    /** Persistent identity of this workspace instance; distinguishes clones at the same path. */
    workspaceId: string;
    binding: ConnectorTriggerLocalBinding;
    localSettings: ConnectorTriggerSetupPlan['localSettings'];
    /** Present for multi-event projects so the user can choose which event this setup configures. */
    events?: ConnectorTriggerSetupEventSelection;
    /** Pins an event to the namespace already used by another binding with the same connection setting. */
    sharedConnection?: ConnectorTriggerSharedConnection;
    /** A previously configured event requires an existing namespace, verified before provisioning. */
    requireExistingSharedNamespace?: boolean;
    /** Verified Trigger Config of a previously configured event sharing this connection setting. */
    configuredSharedEvent?: Pick<ConnectorTriggerConfiguredSharedEvent, 'pollingEndpoint' | 'triggerConfigName'>;
    /** Connections used by events configured earlier in this F5 session, most recent last. */
    reusableConnections?: readonly ConnectorTriggerReusableConnection[];
    /** Connections saved by earlier setups of this project, most recent last; used after session and configured-event defaults. */
    savedConnections?: readonly ConnectorTriggerReusableConnection[];
}

/** A selectable subscription; the same subscription ID may appear once per Azure Resources account. */
export interface ConnectorTriggerSetupSubscriptionOption {
    id: string;
    label: string;
    accountId?: string;
    /** Shown only to distinguish otherwise identical choices; never logged. */
    accountLabel?: string;
}

export interface ConnectorTriggerSetupScopes {
    listSubscriptions(context: IActionContext, showAll: boolean): Promise<ConnectorTriggerSetupSubscriptionOption[]>;
    /** Resolves the exact selected option, including its account; never a different account with the same subscription ID. */
    getSubscription(context: IActionContext, subscription: ConnectorTriggerSetupSubscriptionOption): Promise<ConnectorTriggerSetupTarget['subscription']>;
    listRegions(context: IActionContext, subscription: ConnectorTriggerSetupSubscriptionOption): Promise<{ id: string; label: string; regionCategory?: string }[]>;
    listConnectors(context: IActionContext, scope: ConnectorTriggerSetupScope): Promise<{ id: string; label: string }[]>;
    listEvents(context: IActionContext, scope: ConnectorTriggerSetupScope, connectorId: string): Promise<{ id: string; label: string }[]>;
    signIn(context: IActionContext): Promise<void>;
}

export type ConnectorTriggerSetupScope = Pick<ConnectorTriggerSetupTarget, 'subscription' | 'region'>;

export type ConnectorTriggerSetupStatus = 'provisioning' | 'authenticating' | 'loadingParameters' | 'parameters' | 'saving';

export interface ConnectorTriggerSetupSession {
    readonly cancellationToken: CancellationToken;
    selectResources(): Promise<ConnectorTriggerSetupPlan>;
    updateRequest(request: ConnectorTriggerSetupRequest): Promise<void>;
    collectParameters(request: ConnectorTriggerParameterRequest): Promise<Record<string, ConnectorTriggerParameterValue>>;
    setStatus(status: ConnectorTriggerSetupStatus): void;
    dispose(): void;
}

export interface ConnectorTriggerLocalSettingsWriter {
    /**
     * When expected is provided, throws ConnectorTriggerLocalSettingsChangedError without writing if
     * any listed setting's current value differs from the reviewed value. An undefined expected
     * value means the setting was reviewed as absent. Names match case-insensitively, like the host.
     */
    write(
        context: IActionContext,
        projectPath: string,
        values: Readonly<Record<string, string>>,
        expected?: Readonly<Record<string, string | undefined>>,
    ): Promise<void>;
}

/**
 * Per-machine store of the connections this project's completed setups used, so later F5 sessions and
 * newly added triggers default to them. Holds only resource IDs and their Azure scope, never secrets.
 */
export interface ConnectorTriggerConnectionDefaultsStore {
    /** Most recent last. */
    read(projectPath: string): Promise<ConnectorTriggerReusableConnection[]>;
    record(projectPath: string, connection: ConnectorTriggerReusableConnection): Promise<void>;
}

export interface ConnectorTriggerWorkspaceIdentityStore {
    /** Returns a persistent identity for this workspace instance, creating it on first use. */
    get(projectPath: string): Promise<string>;
}

/**
 * Lets the standard Functions host task authenticate with the Azure Resources sign-in through azd external
 * authentication. Implementations never write credentials or tokens to local.settings.json.
 */
export interface ConnectorTriggerAzdAuthPreparer {
    /**
     * Ensures azd is installed, prompting to install it, and starts or updates the project's token server.
     * Returns false when azd is unavailable.
     */
    prepare(context: IActionContext, projectPath: string, options: {
        /** Tenants of the project's connections; the server rejects token requests for any other tenant. */
        tenantIds: (string | undefined)[];
        /** Selects AzureDeveloperCliCredential in the host task because nothing else selects a credential. */
        pinCredential: boolean;
    }): Promise<boolean>;
    /** The account the token server uses for `tenantId`, if one was selected. */
    getAccount(projectPath: string, tenantId: string): ConnectorAzdAuthAccount | undefined;
    /** Uses the account and cloud that setup authorized for its tenant, replacing any earlier selection there. */
    updateIdentity(projectPath: string, selection: ConnectorAzdAuthAccount & { tenantId: string }): Promise<void>;
    /**
     * Restricts the token server to `tenants` and obtains consent for the polling audience before starting the
     * Functions host, prompting for an account when the selected one is signed out or none is selected.
     */
    authorize(context: IActionContext, projectPath: string, tenants: (string | undefined)[]): Promise<void>;
    /** Stops injecting the project's auth environment when it no longer uses this credential. */
    dispose(projectPath: string): void;
}

export interface ConnectorTriggerF5Runtime {
    now(): number;
    delay(milliseconds: number): Promise<void>;
    openExternal(url: string): Promise<boolean>;
    withProgress<T>(
        title: string,
        task: (token: CancellationToken) => Promise<T>,
    ): Promise<T>;
}

export interface ConnectorTriggerF5Dependencies {
    bindingResolver: ConnectorTriggerBindingResolver;
    gateway: ConnectorTriggerGateway;
    projectStore: ConnectorTriggerProjectMetadataStore;
    operationResolver: ConnectorTriggerOperationResolver;
    openSetup(context: IActionContext, request: ConnectorTriggerSetupRequest): Promise<ConnectorTriggerSetupSession>;
    localSettingsWriter?: ConnectorTriggerLocalSettingsWriter;
    workspaceIdentity?: ConnectorTriggerWorkspaceIdentityStore;
    /** When omitted, connections are neither saved nor offered as project defaults. */
    connectionDefaults?: ConnectorTriggerConnectionDefaultsStore;
    runtime?: ConnectorTriggerF5Runtime;
    useVscodeCredential?: boolean;
    /** Reuses the existing multi-event setup panel instead of opening another one. */
    setupSession?: ConnectorTriggerSetupSession;
    /** Keeps an owned setup panel open after this event completes or the user switches events. */
    keepSetupOpen?: boolean;
    /** Defaults to the installed-azd check and the azd external authentication server. */
    azdAuth?: ConnectorTriggerAzdAuthPreparer;
    /**
     * Rejects the subscription selected for setup before any Azure resource changes when the local host could not
     * use its account, for example because another event uses a different account in the same tenant.
     */
    validateVscodeAccount?(context: IActionContext, subscription: ConnectorTriggerSetupTarget['subscription']): Promise<void>;
    /** Reads only encrypted tenant values without changing the project settings file. */
    readEncryptedTenants?(context: IActionContext, projectPath: string, encryptedValues: readonly string[], environment: NodeJS.ProcessEnv): Promise<string[]>;
    /** Multi-event projects only: the events shown in the setup screen's event selector. */
    setupEvents?: ConnectorTriggerSetupEventSelection;
    /** Multi-event projects only: reuse the namespace already configured for this connection setting. */
    sharedConnection?: ConnectorTriggerSharedConnection;
    /** A configured sibling whose polling endpoint must be preserved across F5 sessions. */
    configuredSharedEvent?: ConnectorTriggerConfiguredSharedEvent;
    /** Multi-event projects only: connections used by events configured earlier in this F5 session. */
    reusableConnections?: readonly ConnectorTriggerReusableConnection[];
    /** Prevent replacing a valid polling endpoint shared by multiple event bindings. */
    protectSharedPollingEndpoint?: boolean;
    /**
     * How the caller will start the local Functions host after setup. When omitted, setup cannot
     * verify the host's polling identity and grants no connection access.
     */
    hostLaunch?: ConnectorTriggerHostLaunch;
}
