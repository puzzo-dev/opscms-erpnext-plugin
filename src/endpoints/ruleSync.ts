import type { CollectionSlug, Endpoint, PayloadRequest } from 'payload'

import { getCredentials } from '../connection'
import { deleteErpRecord, getUpsertKeyMapping, upsertErpRecord, type ERPNextSyncRule } from '../sync/runSyncRule'
import { syncMappingProblem, syncTargetProblem, syncUpdatesOnly } from '../sync/target'
import { checkRateLimit, getClientIp } from '../utils/rateLimit'
import { canLock, tableOf, withRowLock } from '../utils/rowLock'
import { verifyERPNextWebhookSignature } from '../utils/webhookSignature'
import { filtersAccept } from '../webhooks/webhooks'

/**
 * The receiver for ONE sync rule's webhook (POST /api/erpnext-rule-sync?site=<slug>&rule=<id>).
 *
 * Each sync rule has webhooks of its own in ERPNext (webhooks/webhooks.ts), and each carries its rule's id, so a delivery is applied to the rule it was made
 * for and to no other. (The plugin's own receiver, /erpnext-sync, applies a delivery to EVERY active rule of the DocType, which is wrong the moment two
 * rules cover the same DocType with different filters.) The checks are the plugin's: the body is bounded, it is signed with the site's webhook secret
 * (ERPNext's own `X-Frappe-Webhook-Signature`, base64, or `X-ERPNext-Signature`, hex), and the rule may only write where a rule is allowed to.
 *
 * One thing more: a rule never CREATES a customer, nor a record of a collection whose plugin says a sync only updates it (a shop's orders). A Sales Order rule
 * that carried status changes into the orders would otherwise fill the shop with an order for every Sales Order ERPNext has ever held. Such a rule only moves a status: the
 * document is found by the rule's key, ERPNext's status is turned into the shop's by the rule's status mappings, and that is all that is written (through the
 * ordinary update, so the shop's own hooks run: this is what tells the customer their order moved). A record the CMS does not hold is answered "skipped".
 */
const MAX_DELIVERY_BYTES = 1024 * 1024
const DELIVERIES_PER_MINUTE = 600
/** Collections a sync may move a status in but never create into or otherwise write. An installed plugin says it of its own (`syncUpdatesOnly`). */
export const NO_CREATE: ReadonlySet<string> = new Set(['customers'])

const json = (body: unknown, status: number) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } })
const unauthorised = () => json({ error: 'Invalid signature' }, 401)

async function readBounded(body: ReadableStream | null, max: number): Promise<string | null> {
    if (!body) return ''
    const reader = body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        total += value.byteLength
        if (total > max) {
            await reader.cancel().catch(() => undefined)
            return null
        }
        chunks.push(value)
    }
    return Buffer.concat(chunks).toString('utf8')
}

const relationId = (value: unknown): string | number | null => (value && typeof value === 'object' ? ((value as { id?: string | number }).id ?? null) : ((value as string | number | null | undefined) ?? null))

type StatusMapping = { erpStatus?: string | null; payloadStatus?: string | null }

/** Where a document keeps the time of the newest ERPNext delivery applied to it. */
const MODIFIED_FIELD = 'erp_modified'
const collectionHasField = (req: PayloadRequest, collection: string, name: string): boolean => {
    const fields = (req.payload.collections as unknown as Record<string, { config?: { fields?: Array<{ name?: string }> } }> | undefined)?.[collection]?.config?.fields
    return Array.isArray(fields) && fields.some((field) => field.name === name)
}
/** ERPNext's `modified` ("2026-11-16 12:34:56.789012", the seconds' fraction absent when zero) in one form that sorts as text; null for anything else. */
export function modifiedStamp(value: unknown): string | null {
    return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d{1,6})?$/.test(value.trim()) ? value.trim().replace('T', ' ') : null
}

/** Moves the status of the document a delivery is about, by the rule's key and status mappings. Writes nothing else. */
export async function moveStatus(req: PayloadRequest, rule: ERPNextSyncRule & { statusMappings?: StatusMapping[] | null }, siteId: string | number, data: Record<string, unknown>): Promise<Record<string, unknown>> {
    const key = getUpsertKeyMapping(rule)
    if (!key || (key.transform && key.transform !== 'none')) return { action: 'skipped', reason: 'This rule has no plain key to find the document by.' }
    if (!rule.statusField || !rule.statusMappings?.length) return { action: 'skipped', reason: 'This rule has no status field and status mappings, so there is nothing to move.' }
    // The two fields this writes are the rule's own choice, so they are held to the same rule as any mapped field: never an identity field, never one the
    // platform alone writes (an order's payment state, say).
    const fieldProblem = syncMappingProblem(req.payload, rule.targetCollection, [{ payload_field: rule.statusField }, ...(rule.syncedAtField ? [{ payload_field: rule.syncedAtField }] : [])])
    if (fieldProblem) return { action: 'skipped', reason: fieldProblem }
    const value = data[key.erp_field]
    if (value === undefined || value === null || value === '') return { action: 'skipped', reason: `The delivery has no ${key.erp_field}.` }
    const found = await req.payload.find({ collection: rule.targetCollection as CollectionSlug, where: { and: [{ site: { equals: siteId } }, { [key.payload_field]: { equals: value } }] } as never, limit: 1, depth: 0, overrideAccess: true })
    const doc = found.docs[0] as unknown as Record<string, unknown> & { id: number | string } | undefined
    if (!doc) return { action: 'skipped', reason: `The CMS does not hold this ${rule.targetCollection} document, and a sync never creates one.` }
    // The rule's filters are applied again to what arrived, as they are NOW: a delivery that was held up, or sent before the rule was changed, is not applied if the
    // record would not be accepted today.
    const accepts = filtersAccept(rule.filters, data)
    if (!accepts.accepted) return { action: 'skipped', reason: `The rule's filters no longer accept this record (${accepts.filter}).` }
    const erpStatus = String(data.status ?? '')
    const mapped = rule.statusMappings.find((m) => m.erpStatus === erpStatus)?.payloadStatus
    if (!mapped) return { action: 'skipped', reason: `No status mapping for "${erpStatus}".` }
    const collection = rule.targetCollection as CollectionSlug
    const stamped = collectionHasField(req, rule.targetCollection, MODIFIED_FIELD)
    const at = stamped ? modifiedStamp(data.modified) : null
    const decide = async (lockedReq: PayloadRequest | undefined, current: Record<string, unknown> & { id: number | string }): Promise<Record<string, unknown>> => {
        // Deliveries can arrive out of order: one older than the newest already applied is not applied. The time is ERPNext's own `modified` (text of a fixed form, so it is
        // compared as text); a delivery with none (a webhook made before it was asked for) is applied as it always was, and a collection with nowhere to keep it has no check.
        const seen = stamped && typeof current[MODIFIED_FIELD] === 'string' ? (current[MODIFIED_FIELD] as string) : null
        if (at && seen && at < seen) return { action: 'skipped', reason: `This delivery (${at}) is older than the one already applied (${seen}).` }
        const keep = at && (!seen || at > seen) ? { [MODIFIED_FIELD]: at } : {}
        const write = (changes: Record<string, unknown>) =>
            req.payload.update({ collection, id: current.id, data: changes as never, overrideAccess: true, depth: 0, context: { fromErpSync: true }, ...(lockedReq ? { req: lockedReq } : {}) })
        if (current[rule.statusField!] === mapped) {
            // Newer, but nothing to change: the time still moves up, so an older delivery that comes after it cannot undo it.
            if (Object.keys(keep).length > 0) await write(keep)
            return { action: 'unchanged', id: current.id, status: mapped }
        }
        const synced = rule.syncedAtField ? { [rule.syncedAtField]: new Date().toISOString() } : {}
        await write({ [rule.statusField!]: mapped, ...synced, ...keep })
        return { action: 'updated', id: current.id, status: mapped, was: current[rule.statusField!] }
    }
    // The document's row is locked, and read again under the lock, before the delivery's time is compared with the stored one and the write is made: two deliveries for the
    // same document are applied one after the other, so the older one cannot overwrite what the newer one wrote between this check and this write. (Hooks run on the write as
    // for any save.)
    if (!canLock(req.payload)) return decide(undefined, doc)
    return withRowLock(req.payload, tableOf(rule.targetCollection), doc.id, async (lockedReq) => {
        const fresh = ((await req.payload.findByID({ collection, id: doc.id, depth: 0, overrideAccess: true, req: lockedReq }).catch(() => null)) as (Record<string, unknown> & { id: number | string }) | null) ?? doc
        return decide(lockedReq, fresh)
    })
}

export const erpRuleSyncEndpoint: Endpoint = {
    path: '/erpnext-rule-sync',
    method: 'post',
    handler: async (req) => {
        const log = (level: 'info' | 'warn' | 'error', msg: string, meta?: Record<string, unknown>) => req.payload.logger[level](`[ERPNext-RuleSync] ${msg}${meta ? ` ${JSON.stringify(meta)}` : ''}`)
        try {
            const declared = Number(req.headers.get('content-length'))
            if (Number.isFinite(declared) && declared > MAX_DELIVERY_BYTES) return json({ error: 'Request body too large' }, 413)
            const url = new URL(req.url ?? '', 'http://localhost')
            const slug = url.searchParams.get('site') ?? ''
            const ruleParam = url.searchParams.get('rule') ?? ''
            if (!slug || !/^\d+$/.test(ruleParam)) return json({ error: 'Missing ?site= or ?rule=' }, 400)
            const throttle = await checkRateLimit(`erpnext-rule-sync:${getClientIp(req)}`, DELIVERIES_PER_MINUTE, 60_000)
            if (!throttle.allowed) {
                log('warn', 'request rate limited', { slug, rule: ruleParam })
                return json({ error: 'Too many requests' }, 429)
            }

            const rawBody = typeof req.body === 'string' ? req.body : await readBounded(req.body as ReadableStream | null, MAX_DELIVERY_BYTES)
            if (rawBody === null) return json({ error: 'Request body too large' }, 413)

            // The same answer for an unknown site, a site without ERPNext, a rule that is not this site's and a wrong signature: nothing is learned about what exists.
            const sites = await req.payload.find({ collection: 'sites', where: { slug: { equals: slug } }, limit: 1, depth: 0, overrideAccess: true })
            if (sites.totalDocs === 0) {
                log('warn', 'unknown site', { slug, rule: ruleParam })
                return unauthorised()
            }
            const siteId = sites.docs[0].id
            const configs = await req.payload.find({ collection: 'erpnext-config' as CollectionSlug, where: { and: [{ site: { equals: siteId } }, { isActive: { equals: true } }] } as never, limit: 1, depth: 0, overrideAccess: true, context: { preventMasking: true } })
            const secret = (configs.docs[0] as unknown as { webhookSecret?: string } | undefined)?.webhookSecret
            if (!secret) {
                log('warn', 'site has no active webhook secret', { slug, rule: ruleParam })
                return unauthorised()
            }
            const frappe = req.headers.get('x-frappe-webhook-signature')
            const signature = req.headers.get('x-erpnext-signature') || (frappe ? Buffer.from(frappe, 'base64').toString('hex') : '')
            if (!signature || !verifyERPNextWebhookSignature(rawBody, signature, secret)) {
                log('warn', 'signature verification failed', { slug })
                return unauthorised()
            }

            const found = (await req.payload.findByID({ collection: 'erpnext-sync-rules' as CollectionSlug, id: ruleParam, depth: 0, overrideAccess: true }).catch(() => null)) as unknown as (ERPNextSyncRule & { id: number | string; isActive?: boolean }) | null
            // The rule's target is trimmed once, here (a stray space must not make the guard and the write disagree about which collection it is), and every step below is given this one value.
            const rule = found && typeof found.targetCollection === 'string' ? { ...found, targetCollection: found.targetCollection.trim() } : found
            if (!rule || String(relationId(rule.site)) !== String(siteId)) {
                log('warn', 'sync rule not owned by site', { slug, rule: ruleParam })
                return unauthorised()
            }
            if (rule.isActive !== true) return json({ skipped: 'This sync rule is switched off.' }, 200)

            let payload: { event?: string; doctype?: string; data?: Record<string, unknown> }
            try {
                payload = JSON.parse(rawBody) as typeof payload
            } catch {
                return json({ error: 'Invalid JSON body' }, 400)
            }
            const { event = '', doctype, data = {} } = payload
            if (!doctype || doctype !== rule.doctype) return json({ error: `This rule is for ${rule.doctype}, not ${doctype ?? 'nothing'}.` }, 400)

            const refused = syncTargetProblem(req.payload, rule.targetCollection) ?? syncMappingProblem(req.payload, rule.targetCollection, rule.field_mappings)
            if (refused) {
                log('error', `refused: rule ${rule.id} is not allowed (${refused})`)
                return json({ error: 'This sync rule is not allowed.' }, 403)
            }

            log('info', 'received', { rule: rule.id, event, doctype, name: data.name })
            if (NO_CREATE.has(rule.targetCollection) || syncUpdatesOnly(req.payload, rule.targetCollection)) {
                // A cancelled or deleted Sales Order is a status like any other here (it is not removed from the shop): the mappings decide.
                return json({ rule: rule.id, doctype, event, ...(await moveStatus(req, rule, siteId, data)) }, 200)
            }
            if (/trash|delete|cancel/i.test(event)) {
                const result = await deleteErpRecord(req, rule, data, siteId, log)
                return json({ rule: rule.id, doctype, event, ...result }, 200)
            }
            const creds = await getCredentials(req.payload, slug, req).catch(() => null)
            const result = await upsertErpRecord(req, rule, data, siteId, creds ?? undefined, log)
            return json({ rule: rule.id, doctype, event, ...result }, 200)
        } catch (error) {
            req.payload.logger.error({ err: error }, '[ERPNext-RuleSync] unexpected error')
            return json({ error: 'Internal server error' }, 500)
        }
    },
}
