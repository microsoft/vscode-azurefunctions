/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { AppInsightsCreateStep, AppInsightsListStep, AppKind, AppServicePlanCreateStep, AppServicePlanListStep, CustomLocationListStep, DomainNameLabelScope, LogAnalyticsCreateStep, SiteDomainNameLabelScopeStep, SiteNameStep, WebsiteOS, type IAppServiceWizardContext } from "@microsoft/vscode-azext-azureappservice";
import { CommonRoleDefinitions, createRoleId, LocationListStep, ResourceGroupCreateStep, ResourceGroupListStep, RoleAssignmentExecuteStep, StorageAccountCreateStep, StorageAccountKind, StorageAccountListStep, StorageAccountPerformance, StorageAccountReplication, type INewStorageAccountDefaults, type Role } from "@microsoft/vscode-azext-azureutils";
import { type AzureWizardExecuteStep, type AzureWizardPromptStep, type ISubscriptionContext } from "@microsoft/vscode-azext-utils";
import { FuncVersion, latestGAVersion, tryParseFuncVersion } from "../../FuncVersion";
import { DurableBackend, funcVersionSetting, ProjectLanguage } from "../../constants";
import { tryGetLocalFuncVersion } from "../../funcCoreTools/tryGetLocalFuncVersion";
import { localize } from "../../localize";
import { type ICreateFunctionAppContext } from "../../tree/SubscriptionTreeItem";
import { createActivityContext } from "../../utils/activityUtils";
import { durableUtils } from "../../utils/durableUtils";
import { getRootFunctionsWorkerRuntime, getWorkspaceSetting, getWorkspaceSettingFromAnyFolder } from "../../vsCodeConfig/settings";
import { AuthenticationPromptStep } from "./AuthenticationPromptStep";
import { FunctionAppCreateStep } from "./FunctionAppCreateStep";
import { allAvailableFunctionAppHostingPlans, FunctionAppHostingPlans, FunctionAppHostingPlanStep, isFlexConsumptionSupported } from "./FunctionAppHostingPlanStep";
import { type IFunctionAppWizardContext } from "./IFunctionAppWizardContext";
import { ConfigureCommonNamesStep } from "./UniqueNamePromptStep";
import { ContainerizedFunctionAppCreateStep } from "./containerImage/ContainerizedFunctionAppCreateStep";
import { DeployWorkspaceProjectStep } from "./containerImage/DeployWorkspaceProjectStep";
import { detectDockerfile } from "./containerImage/detectDockerfile";
import { FunctionAppStackStep } from "./stacks/FunctionAppStackStep";

export async function createCreateFunctionAppComponents(context: ICreateFunctionAppContext,
    subscription: ISubscriptionContext,
    language?: string | undefined): Promise<{
        wizardContext: IFunctionAppWizardContext;
        promptSteps: AzureWizardPromptStep<IFunctionAppWizardContext>[];
        executeSteps: AzureWizardExecuteStep<IFunctionAppWizardContext>[];
    }> {

    const version: FuncVersion = await getDefaultFuncVersion(context);
    context.telemetry.properties.projectRuntime = version;

    const wizardContext: IFunctionAppWizardContext = Object.assign(context, subscription, {
        newSiteKind: AppKind.functionapp,
        resourceGroupDeferLocationStep: true,
        version,
        language,
        ...(await createActivityContext())
    });

    wizardContext.activityChildren = [];

    const promptSteps: AzureWizardPromptStep<IFunctionAppWizardContext>[] = [];
    const executeSteps: AzureWizardExecuteStep<IFunctionAppWizardContext>[] = [];

    const storageAccountCreateOptions: INewStorageAccountDefaults = {
        kind: StorageAccountKind.StorageV2,
        performance: StorageAccountPerformance.Standard,
        replication: StorageAccountReplication.LRS
    };

    wizardContext.dockerfilePath = await detectDockerfile(wizardContext);

    if (wizardContext.workspaceFolder) {
        wizardContext.durableStorageType = await durableUtils.getStorageTypeFromWorkspace(language, wizardContext.workspaceFolder.uri.fsPath);
        wizardContext.telemetry.properties.durableStorageType = wizardContext.durableStorageType;
    }

    // #region SiteNameStep pre-requisites
    if (!context.advancedCreation) {
        LocationListStep.addStep(wizardContext, promptSteps);
    } else {
        CustomLocationListStep.addStep(wizardContext, promptSteps);
        promptSteps.push(new ResourceGroupListStep());
    }

    promptSteps.push(new SiteDomainNameLabelScopeStep());
    if (!wizardContext.advancedCreation) {
        wizardContext.newSiteDomainNameLabelScope = DomainNameLabelScope.Tenant;
        wizardContext.telemetry.properties.siteDomainNameLabelScope = DomainNameLabelScope.Tenant;
    }
    // #endregion

    promptSteps.push(new SiteNameStep(wizardContext.dockerfilePath ? "containerizedFunctionApp" : "functionApp"));

    if (wizardContext.dockerfilePath) {
        const containerizedfunctionAppWizard = await createContainerizedFunctionAppWizard();
        promptSteps.push(...containerizedfunctionAppWizard.promptSteps);
        executeSteps.push(...containerizedfunctionAppWizard.executeSteps);
    } else {
        const functionAppWizard = await createFunctionAppWizard(wizardContext);
        promptSteps.push(...functionAppWizard.promptSteps);
        executeSteps.push(...functionAppWizard.executeSteps);
    }
    promptSteps.push(new AuthenticationPromptStep());

    if (!wizardContext.advancedCreation) {
        const flexSupported = isFlexConsumptionSupported(wizardContext);
        if (!wizardContext.dockerfilePath && !flexSupported && wizardContext.durableStorageType === DurableBackend.DTS) {
            // Durable Task Scheduler requires Flex Consumption or Premium, and the default flow can't configure Premium
            throw new Error(localize('dtsRequiresAdvancedInChina', 'Durable Task Scheduler requires a Flex Consumption or Premium plan. Flex Consumption is not available in this cloud, so use "Create Function App in Azure... (Advanced)" and select a Premium plan.'));
        }
        // if the user is deploying to a container app, do not use a flex consumption plan
        // if Flex Consumption is unsupported (e.g. Azure China), use a Consumption plan instead
        wizardContext.useFlexConsumptionPlan = !wizardContext.dockerfilePath && flexSupported;
        wizardContext.useConsumptionPlan = !wizardContext.dockerfilePath && !wizardContext.useFlexConsumptionPlan;
        // Some languages (e.g. Go) use a different worker runtime ('native') than their stacks API value ('go')
        const stackFilterOverrides: Partial<Record<ProjectLanguage, string>> = {
            [ProjectLanguage.Go]: 'go',
        };
        wizardContext.stackFilter = stackFilterOverrides[wizardContext.language as ProjectLanguage]
            ?? getRootFunctionsWorkerRuntime(wizardContext.language);
        promptSteps.push(new ConfigureCommonNamesStep());
        executeSteps.push(new ResourceGroupCreateStep());
        executeSteps.push(new StorageAccountCreateStep(storageAccountCreateOptions));
        executeSteps.push(new AppInsightsCreateStep());
        if (!wizardContext.dockerfilePath) {
            executeSteps.push(new AppServicePlanCreateStep());
            executeSteps.push(new LogAnalyticsCreateStep());
        }
    } else {
        promptSteps.push(new StorageAccountListStep(
            storageAccountCreateOptions,
            {
                // The account type must support blobs, queues, and tables.
                // See: https://aka.ms/Cfqnrc
                kind: [
                    // Blob-only accounts don't support queues and tables
                    StorageAccountKind.BlobStorage
                ],
                performance: [
                    // Premium performance accounts don't support queues and tables
                    StorageAccountPerformance.Premium
                ],
                learnMoreLink: 'https://aka.ms/Cfqnrc'
            }
        ));
        promptSteps.push(new AppInsightsListStep());
    }

    executeSteps.push(new RoleAssignmentExecuteStep(() => {
        const role: Role = {
            scopeId: wizardContext?.storageAccount?.id,
            roleDefinitionId: createRoleId(wizardContext?.subscriptionId, CommonRoleDefinitions.storageBlobDataContributor),
            roleDefinitionName: CommonRoleDefinitions.storageBlobDataContributor.roleName
        };

        return [role];
    }));
    const storageProvider = 'Microsoft.Storage';
    LocationListStep.addProviderForFiltering(wizardContext, storageProvider, 'storageAccounts');

    return {
        wizardContext,
        promptSteps,
        executeSteps
    };
}

async function getDefaultFuncVersion(context: ICreateFunctionAppContext): Promise<FuncVersion> {
    const settingValue: string | undefined = context.workspaceFolder ? getWorkspaceSetting(funcVersionSetting, context.workspaceFolder) : getWorkspaceSettingFromAnyFolder(funcVersionSetting);
    // Try to get VS Code setting for version (aka if they have a project open)
    let version: FuncVersion | undefined = tryParseFuncVersion(settingValue);
    context.telemetry.properties.runtimeSource = 'VSCodeSetting';

    if (version === undefined) {
        // Try to get the version that matches their local func cli
        version = await tryGetLocalFuncVersion(context, undefined);
        context.telemetry.properties.runtimeSource = 'LocalFuncCli';
    }

    if (version === undefined) {
        version = latestGAVersion;
        context.telemetry.properties.runtimeSource = 'Backup';
    }

    return version;
}

async function createFunctionAppWizard(wizardContext: IFunctionAppWizardContext): Promise<{ promptSteps: AzureWizardPromptStep<IAppServiceWizardContext>[], executeSteps: AzureWizardExecuteStep<IAppServiceWizardContext>[] }> {
    const promptSteps: AzureWizardPromptStep<IAppServiceWizardContext>[] = [];
    const executeSteps: AzureWizardExecuteStep<IAppServiceWizardContext>[] = [];

    promptSteps.push(new FunctionAppHostingPlanStep(
        getAvailableFunctionAppHostingPlans(wizardContext) /** availablePlans */,
    ));
    promptSteps.push(new FunctionAppStackStep());

    if (wizardContext.advancedCreation) {
        promptSteps.push(new AppServicePlanListStep());
    }

    if (wizardContext.version === FuncVersion.v1) { // v1 doesn't support linux
        wizardContext.newSiteOS = WebsiteOS.windows;
    }

    executeSteps.push(new FunctionAppCreateStep());

    return { promptSteps, executeSteps };
}

async function createContainerizedFunctionAppWizard(): Promise<{ promptSteps: AzureWizardPromptStep<IAppServiceWizardContext>[], executeSteps: AzureWizardExecuteStep<IAppServiceWizardContext>[] }> {
    const promptSteps: AzureWizardPromptStep<IAppServiceWizardContext>[] = [];
    const executeSteps: AzureWizardExecuteStep<IAppServiceWizardContext>[] = [];

    executeSteps.push(new DeployWorkspaceProjectStep());
    executeSteps.push(new ContainerizedFunctionAppCreateStep());

    return { promptSteps, executeSteps };
}

function getAvailableFunctionAppHostingPlans(context: IFunctionAppWizardContext): Set<FunctionAppHostingPlans> {
    const availablePlans = new Set<FunctionAppHostingPlans>();

    switch (true) {
        case context.useFlexConsumptionPlan:
            availablePlans.add(FunctionAppHostingPlans.Flex);
            break;

        case context.durableStorageType === DurableBackend.DTS:
            if (context.advancedCreation) {
                availablePlans.add(FunctionAppHostingPlans.Premium);
            }
            availablePlans.add(FunctionAppHostingPlans.Flex);
            break;

        default:
            return allAvailableFunctionAppHostingPlans;
    }

    return availablePlans;
}
