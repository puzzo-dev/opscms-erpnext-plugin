/**
 * What ERPNext Sync offers the platform and other plugins. Types only: nothing here runs. A plugin that asks for one of these adds this package as a
 * development dependency and writes `import type {} from 'opscms-erpnext-plugin/capabilities'`.
 *
 * A change that breaks one of these types is a new name (`erp.getCredentials.v2`), and the old name stays offered until nothing asks for it.
 */
// Without this line the compiler reads the block at the end as a new module of that name, which it refuses, and not as an addition to the SDK.
import type {} from 'opscms-sdk'
import type { Payload, PayloadRequest } from 'payload'

/** The connection to ERPNext, as a site has saved it. Secrets are decrypted. */
export interface ErpCredentials {
    url: string
    apiKey?: string
    apiSecret?: string
    oauthAccessToken?: string
    authMethod?: 'api_key' | 'oauth'
    company?: string
    autoInjectCompany?: boolean
}

/**
 * A rule that says how a record of ERPNext becomes a row of a collection. Only the parts the platform reads are named here. The plugin keeps the rest, so
 * the platform can pass a rule it was given back to the plugin without knowing its shape.
 */
export interface ErpSyncRuleView {
    id: string | number
    site: string | number | { id: string | number }
    doctype: string
    targetCollection: string
    updateOnly?: boolean
    isActive?: boolean
    statusField?: string | null
    statusMappings?: Array<{ erpStatus?: string | null; payloadStatus?: string | null; customerGroup?: string | null }>
    syncedAtField?: string | null
    [more: string]: unknown
}

/** What a sync reports as it goes. */
export type ErpLog = (level: 'info' | 'warn' | 'error', message: string, meta?: Record<string, unknown>) => void

/** How a value of ERPNext is changed on its way into the row. */
export type ErpMappingTransform = 'none' | 'strip_html' | 'slugify' | 'link' | 'lookup'

/** The field that identifies a record, so an ERPNext record finds the row it belongs to. The platform reads `transform` to see whether the key is a plain one. */
export interface ErpUpsertKey {
    erp_field: string
    payload_field: string
    transform?: ErpMappingTransform | null
}

/** What a pull of every record of a rule found. */
export interface ErpBackfillStats {
    pulled: number
    created: number
    updated: number
    /** Deliberately not synced: no upsert key configured, or the record has no value for it. */
    skipped: number
    /** Tried to sync and errored: almost always the target collection's validation. */
    failed: number
    /** A few of the distinct messages behind `failed`, newest last. */
    errors: string[]
}

/** The company an ERPNext connection is set to, and the currency ERPNext says that company works in. */
export interface ErpCompanyCurrencyView {
    company: string
    currency: string
}

declare module 'opscms-sdk' {
    interface SiteCapabilities {
        /** Whether the site has a connection switched on, working or not. A shop with one leaves prices and discounts to ERPNext. */
        'erp.connectionOn': (payload: Payload, siteId: number | string, req?: PayloadRequest) => Promise<boolean>
        /** The connected company and its currency; null when no connection is switched on, or ERPNext has not told it the currency. */
        'erp.companyCurrency': (payload: Payload, siteId: number | string, req?: PayloadRequest) => Promise<ErpCompanyCurrencyView | null>
        'erp.getCredentials': (payload: Payload, siteSlug?: string | null, req?: PayloadRequest) => Promise<ErpCredentials | null>
        'erp.upsertRecord': (
            req: PayloadRequest,
            rule: ErpSyncRuleView,
            erpRecord: Record<string, unknown>,
            siteId: string | number,
            credentials?: ErpCredentials,
            log?: ErpLog,
        ) => Promise<{ action: 'created' | 'updated' | 'skipped'; id?: string | number; key?: unknown }>
        'erp.deleteRecord': (
            req: PayloadRequest,
            rule: ErpSyncRuleView,
            erpRecord: Record<string, unknown>,
            siteId: string | number,
            log?: ErpLog,
        ) => Promise<{ action: 'deleted' | 'skipped'; id?: string | number }>
        'erp.backfillRule': (req: PayloadRequest, rule: ErpSyncRuleView, credentials: ErpCredentials, log?: ErpLog) => Promise<ErpBackfillStats>
    }

    interface AnySiteCapabilities {
        'erp.authHeaders': (credentials: ErpCredentials) => Record<string, string>
        'erp.fetchFields': (rule: ErpSyncRuleView) => string[]
        'erp.upsertKeyMapping': (rule: ErpSyncRuleView) => ErpUpsertKey | null
        'erp.verifyWebhookSignature': (rawBody: string, signature: string, secret: string, encoding?: 'hex' | 'base64') => boolean
    }
}
