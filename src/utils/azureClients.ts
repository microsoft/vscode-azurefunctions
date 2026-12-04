/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { type ApplicationInsightsManagementClient } from '@azure/arm-appinsights';
import { type WebSiteManagementClient } from '@azure/arm-appservice';
import { type CosmosDBManagementClient } from '@azure/arm-cosmosdb';
import { type EventHubManagementClient } from '@azure/arm-eventhub';
import { type ResourceGraphClient } from '@azure/arm-resourcegraph';
import { type ResourceManagementClient } from '@azure/arm-resources';
import { type ServiceBusManagementClient } from '@azure/arm-servicebus';
import { type SqlManagementClient } from '@azure/arm-sql';
import { type ServiceClient } from '@azure/core-client';
import { AzExtClientType, AzExtSubscriptionClientType, createAzureClient, createAzureSubscriptionClient, parseClientContext, type AzExtClientContext } from '@microsoft/vscode-azext-azureutils';

// Lazy-load @azure packages to improve startup performance.
// NOTE: The client is the only import that matters, the rest of the types disappear when compiled to JavaScript


export async function createCosmosDBClient(context: AzExtClientContext): Promise<CosmosDBManagementClient> {
    return createAzureClient(context, (await import('@azure/arm-cosmosdb')).CosmosDBManagementClient);
}

export async function createEventHubClient(context: AzExtClientContext): Promise<EventHubManagementClient> {
    return createAzureClient(context, (await import('@azure/arm-eventhub')).EventHubManagementClient);
}

export async function createServiceBusClient(context: AzExtClientContext): Promise<ServiceBusManagementClient> {
    return createAzureClient(context, (await import('@azure/arm-servicebus')).ServiceBusManagementClient);
}

export async function createSqlClient(context: AzExtClientContext): Promise<SqlManagementClient> {
    return createAzureClient(context, (await import('@azure/arm-sql')).SqlManagementClient);
}

export async function createWebSiteClient(context: AzExtClientContext): Promise<WebSiteManagementClient> {
    // For typecast reasoning, see: https://github.com/microsoft/vscode-azuretools/pull/2184
    return createAzureClient(context, (await import('@azure/arm-appservice')).WebSiteManagementClient as unknown as AzExtClientType<WebSiteManagementClient>);
}

export async function createAppInsightsClient(context: AzExtClientContext): Promise<ApplicationInsightsManagementClient> {
    // For typecast reasoning, see: https://github.com/microsoft/vscode-azuretools/pull/2184
    return createAzureClient(context, (await import('@azure/arm-appinsights')).ApplicationInsightsManagementClient as unknown as AzExtClientType<ServiceClient>) as unknown as ApplicationInsightsManagementClient;
}

export async function createResourceGraphClient(context: AzExtClientContext): Promise<ResourceGraphClient> {
    // For typecast reasoning, see: https://github.com/microsoft/vscode-azuretools/pull/2184
    return createAzureSubscriptionClient(context, (await import('@azure/arm-resourcegraph')).ResourceGraphClient as unknown as AzExtSubscriptionClientType<ResourceGraphClient>);
}

export async function createResourcesClient(context: AzExtClientContext): Promise<ResourceManagementClient> {
    if (parseClientContext(context).isCustomCloud) {
        return <ResourceManagementClient><unknown>createAzureClient(context, (await import('@azure/arm-resources-profile-2020-09-01-hybrid')).ResourceManagementClient);
    } else {
        return createAzureClient(context, (await import('@azure/arm-resources')).ResourceManagementClient);
    }
}

export async function createResourceClient(context: AzExtClientContext): Promise<ResourceManagementClient> {
    return createAzureClient(context, (await import('@azure/arm-resources')).ResourceManagementClient);
}
