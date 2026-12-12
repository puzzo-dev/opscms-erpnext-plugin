import type { AnySiteCapabilities, CapabilityService, SiteCapabilities } from 'opscms-sdk'
import type { CollectionSlug, Payload } from 'payload'

import { authHeaders, getCredentials } from './connection'
import { companyCurrencyOf } from './rules'
import { backfillSyncRule, deleteErpRecord, erpFetchFields, getUpsertKeyMapping, upsertErpRecord } from './sync/runSyncRule'
import { verifyERPNextWebhookSignature } from './utils/webhookSignature'

import './capabilities'

/**
 * What the plugin offers the platform and the other plugins (`capabilities.ts` holds the types). The platform hands a caller a function only for a site that
 * has the plugin switched on, so none of these checks that.
 */

/** The site's connection that is switched on, or null. A site has one. */
async function activeConnection(payload: Payload, siteId: number | string): Promise<Record<string, unknown> | null> {
    const found = await payload.find({
        collection: 'erpnext-config' as CollectionSlug,
        where: { and: [{ site: { equals: siteId } }, { isActive: { equals: true } }] } as never,
        limit: 1,
        depth: 0,
        overrideAccess: true,
    })
    return (found.docs[0] as unknown as Record<string, unknown> | undefined) ?? null
}

const connectionOn: SiteCapabilities['erp.connectionOn'] = async (payload, siteId) => (await activeConnection(payload, siteId)) !== null

const companyCurrency: SiteCapabilities['erp.companyCurrency'] = async (payload, siteId) => {
    const row = await activeConnection(payload, siteId)
    const currency = companyCurrencyOf(row ?? undefined)
    return row && currency && typeof row.erpnextCompany === 'string' ? { company: row.erpnextCompany, currency } : null
}

export function offerCapabilities(service: CapabilityService): void {
    service.provide('erp.connectionOn', connectionOn)
    service.provide('erp.companyCurrency', companyCurrency)
    service.provide('erp.getCredentials', getCredentials as SiteCapabilities['erp.getCredentials'])
    service.provide('erp.upsertRecord', upsertErpRecord as unknown as SiteCapabilities['erp.upsertRecord'])
    service.provide('erp.deleteRecord', deleteErpRecord as unknown as SiteCapabilities['erp.deleteRecord'])
    service.provide('erp.backfillRule', backfillSyncRule as unknown as SiteCapabilities['erp.backfillRule'])
    service.provideForAnySite('erp.authHeaders', authHeaders as AnySiteCapabilities['erp.authHeaders'])
    service.provideForAnySite('erp.fetchFields', erpFetchFields as unknown as AnySiteCapabilities['erp.fetchFields'])
    service.provideForAnySite('erp.upsertKeyMapping', getUpsertKeyMapping as unknown as AnySiteCapabilities['erp.upsertKeyMapping'])
    service.provideForAnySite('erp.verifyWebhookSignature', verifyERPNextWebhookSignature as AnySiteCapabilities['erp.verifyWebhookSignature'])
}
