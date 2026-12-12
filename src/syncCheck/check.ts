import { createHash } from 'node:crypto'

import type { CollectionSlug, Payload, PayloadRequest } from 'payload'

import { authHeaders, getCredentials } from '../connection'
import { backfillSyncRule, type ERPNextSyncRule } from '../sync/runSyncRule'
import { shopCapability } from '../shopCapabilities'
import type { ERPNextCredentials } from '../types'
import { claimOwned, releaseOwned, renewOwned } from '../utils/claims'
import { erpFetch } from '../utils/network'
import { reconnectErpnext, type ErpConnectionStatus } from './reconnect'
import type { ErpFilter, ErpSyncCheckResult, ErpSyncCheckRow, ErpSyncCheckState, ErpSyncCheckTotals } from './types'

/**
 * The scheduled check of the link between ERPNext and the CMS (jobs/erpSyncCheck.ts), run every ten minutes.
 *
 * What it keeps up to date, without anyone pressing a button:
 *   - ERPNext → CMS: for every active sync rule, whatever changed in ERPNext since the last check is pulled and written the way the rule says
 *     (the same code a manual backfill uses). The first check of a rule pulls everything, as its backfill would.
 *   - CMS → ERPNext: orders that were meant to reach ERPNext and have not after a grace period are counted and reported. They are NOT sent
 *     again here: an order may already exist in ERPNext under a reference this side never heard about, and a second send would duplicate it.
 *     The count is the signal; the order workflow's own retry (or a person) resolves it.
 *
 * Every result is written to `erp-sync-checks`, one row per thing, so "is it working" is a look at one list, not a search through logs.
 */

/** An order younger than this is still on its way, not stuck. */
export const ORDER_GRACE_MS = 15 * 60 * 1000
/** The name of the claim a run holds. */
export const CHECK_CLAIM_KEY = 'erp-sync-check'
/** One check may hold the claim this long; past it a crashed check no longer blocks the next. */
export const CHECK_CLAIM_TTL_MS = 9 * 60 * 1000
/** A rule that has never been pulled is not pulled by the check if that would cover more records than this: someone looks first (see checkRule). */
export const FIRST_PULL_LIMIT = 20
/** Rules and connections are read this many at a time, page after page until none are left. */
const PAGE_SIZE = 200
const PROBE_TIMEOUT_MS = 15_000

const CHECKS = 'erp-sync-checks' as CollectionSlug
const SYNC_RULES = 'erpnext-sync-rules' as CollectionSlug

/** Private addresses are refused for an ERPNext host unless a development setting says otherwise (`erpFetch` applies that rule). */
const probeFetch = erpFetch

const idOf = (value: unknown): number | string | null => {
    if (typeof value === 'number' || typeof value === 'string') return value
    if (value && typeof value === 'object' && 'id' in value) return idOf((value as { id: unknown }).id)
    return null
}

/**
 * The rule's own filters (a list, or the same list as text, or a plain object of field → value) with "changed since `since`" added. The
 * result is what ERPNext takes as `filters`. With no `since` the rule's filters are returned as they are.
 */
/**
 * One filter as the list of its parts. A filter is [field, operator, value], but one written through the API can come back as an object whose
 * keys are the positions ({"0": "item_group", "1": "=", "2": "Adun"}); read as a list it would be dropped, and a rule whose filters were
 * dropped pulls every record of its DocType.
 */
export function filterParts(entry: unknown): unknown[] | null {
    if (Array.isArray(entry)) return entry
    if (entry && typeof entry === 'object') {
        const keys = Object.keys(entry as Record<string, unknown>)
        if (keys.length >= 3 && keys.every((k, i) => k === String(i))) return keys.map((k) => (entry as Record<string, unknown>)[k])
    }
    return null
}

export function filtersSince(existing: unknown, since: string | null): ErpFilter[] | string | null {
    const own: ErpFilter[] = []
    let parsed: unknown = existing
    if (typeof existing === 'string') {
        try {
            parsed = existing.trim() === '' ? null : JSON.parse(existing)
        } catch {
            // Not something this can add to: leave the rule's filters exactly as written rather than guess at them.
            return existing
        }
    }
    if (Array.isArray(parsed)) {
        for (const entry of parsed) {
            const parts = filterParts(entry)
            if (parts && parts.length >= 3) own.push(parts as ErpFilter)
        }
    } else if (parsed && typeof parsed === 'object') {
        for (const [field, value] of Object.entries(parsed as Record<string, unknown>)) {
            if (Array.isArray(value)) own.push([field, String(value[0]), value[1]])
            else own.push([field, '=', value])
        }
    }
    if (since) own.push(['modified', '>=', since])
    return own.length > 0 ? own : null
}

/** A copy of the rule that pulls only what changed since `since`, or everything when `since` is null. The stored rule is never touched. */
export function ruleSince(rule: ERPNextSyncRule, since: string | null): ERPNextSyncRule {
    return { ...rule, filters: filtersSince(rule.filters, since) } as ERPNextSyncRule
}

/** The newest `modified` ERPNext holds for a DocType, in ERPNext's own clock, or null when it has no records. Throws when ERPNext does not answer. */
export async function newestModified(creds: ERPNextCredentials, doctype: string, fetcher: typeof fetch = probeFetch): Promise<string | null> {
    const qs = new URLSearchParams({ fields: JSON.stringify(['modified']), order_by: 'modified desc', limit_page_length: '1' })
    const res = await fetcher(`${creds.url}/api/resource/${encodeURIComponent(doctype)}?${qs}`, {
        method: 'GET',
        headers: authHeaders(creds),
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    })
    if (!res.ok) throw new Error(`ERPNext answered ${res.status} for ${doctype}`)
    const body = (await res.json()) as { data?: Array<{ modified?: unknown }> }
    const value = body.data?.[0]?.modified
    return typeof value === 'string' && value !== '' ? value : null
}

/**
 * How many records of the rule's DocType its filters accept in ERPNext right now, counted only up to FIRST_PULL_LIMIT + 1 (names only, and no more than that are
 * downloaded: all that is asked is whether there are more than the limit, so a result of FIRST_PULL_LIMIT + 1 means "more than the limit", not an exact count).
 * Throws when ERPNext does not answer.
 */
export async function countMatching(creds: ERPNextCredentials, rule: ERPNextSyncRule, fetcher: typeof fetch = probeFetch): Promise<number> {
    const filters = filtersSince(rule.filters, null)
    const qs = new URLSearchParams({ fields: JSON.stringify(['name']), limit_page_length: String(FIRST_PULL_LIMIT + 1) })
    if (filters) qs.set('filters', typeof filters === 'string' ? filters : JSON.stringify(filters))
    const res = await fetcher(`${creds.url}/api/resource/${encodeURIComponent(rule.doctype)}?${qs}`, { method: 'GET', headers: authHeaders(creds), signal: AbortSignal.timeout(PROBE_TIMEOUT_MS * 2) })
    if (!res.ok) throw new Error(`ERPNext answered ${res.status} for ${rule.doctype}`)
    const body = (await res.json()) as { data?: unknown[] }
    return body.data?.length ?? 0
}

/** Writes the result of one check over the thing's previous row (or creates the row). */
async function record(payload: Payload, siteId: number | string, key: string, label: string, result: ErpSyncCheckResult, now: Date): Promise<void> {
    const found = await payload.find({ collection: CHECKS, where: { and: [{ site: { equals: siteId } }, { key: { equals: key } }] } as never, limit: 1, depth: 0, overrideAccess: true })
    const row = found.docs[0] as unknown as ErpSyncCheckRow | undefined
    const at = now.toISOString()
    const storedFingerprint = row?.stats?.fingerprint
    const sameRule = storedFingerprint === undefined || result.stats?.fingerprint === undefined || storedFingerprint === result.stats.fingerprint
    const data = {
        site: siteId,
        key,
        label,
        state: result.state,
        message: result.message.slice(0, 1000),
        lastCheckAt: at,
        // Only a clean check moves "last ok"; a failing one keeps the time of the last clean check, so the age of the trouble is visible.
        lastOkAt: result.state === 'ok' ? at : (row?.lastOkAt ?? null),
        // The cursor only moves forward on success: a failed pull must be tried again from the same place.
        // A failed check keeps the cursor it had, unless the rule was changed since that cursor was stored (a different fingerprint): then it is of the old
        // rule, and is dropped so the next check starts the changed rule over.
        cursor: result.state === 'ok' && result.cursor !== undefined ? result.cursor : (sameRule ? (row?.cursor ?? null) : null),
        // A skipped check looked at nothing, so it keeps what the last real check recorded (its rule fingerprint and any hold); every other result states its own.
        stats: result.state === 'skipped' ? (row?.stats ?? null) : (result.stats ?? null),
    }
    const context = { skipWorkflows: true, skipActivityLog: true }
    if (row) await payload.update({ collection: CHECKS, id: row.id, data: data as never, overrideAccess: true, depth: 0, context })
    else await payload.create({ collection: CHECKS, data: data as never, overrideAccess: true, depth: 0, context })
}

async function previousRow(payload: Payload, siteId: number | string, key: string): Promise<ErpSyncCheckRow | null> {
    const found = await payload.find({ collection: CHECKS, where: { and: [{ site: { equals: siteId } }, { key: { equals: key } }] } as never, limit: 1, depth: 0, overrideAccess: true })
    return (found.docs[0] as unknown as ErpSyncCheckRow | undefined) ?? null
}

/** A short fingerprint of what a rule pulls: its DocType, its filters (as the check applies them) and the collection it writes into. */
export function ruleFingerprint(rule: ERPNextSyncRule): string {
    return createHash('sha1').update(JSON.stringify([rule.doctype, rule.targetCollection, filtersSince(rule.filters, null)])).digest('hex').slice(0, 16)
}

/** Checks one sync rule: pulls what ERPNext changed since the last clean check. */
export async function checkRule(req: PayloadRequest, rule: ERPNextSyncRule & { id: number | string }, creds: ERPNextCredentials, siteId: number | string, now: Date): Promise<ErpSyncCheckState> {
    const { payload } = req
    const key = `rule:${rule.id}`
    const label = `${rule.doctype} → ${rule.targetCollection}`
    // What the stored cursor was for: the DocType, the filters and the target. A cursor from a rule that has since been pointed at something else is of no
    // use to the new rule (it would skip everything older than it), so it is ignored and the rule starts over through the first-pull path. A row written
    // before this was kept has no fingerprint and is taken as matching, so existing rules carry on from where they are.
    const fingerprint = ruleFingerprint(rule)
    const put = (result: ErpSyncCheckResult) => record(payload, siteId, key, label, { ...result, stats: { ...(result.stats ?? {}), fingerprint } }, now)
    // A hold survives a failed check while the rule has still never been pulled: the owner's backfill is compared with WHEN the rule was held (kept from the
    // first hold), not with the last check, which a failing check moves on every ten minutes and would make an earlier backfill look like it came first.
    let carried: { held?: number; heldAt?: string } = {}
    try {
        const previous = await previousRow(payload, siteId, key)
        const stored = (previous?.stats as { fingerprint?: string } | null | undefined)?.fingerprint
        // The hold the rule already has is carried from the moment it is read: if ERPNext then does not answer (the probe below throws), the failure is recorded with it,
        // so the owner's confirmation is still there when ERPNext is back.
        if (stored === undefined || stored === fingerprint) {
            const earlier = previous?.stats?.held
            if (typeof earlier === 'number') carried = { held: earlier, ...(previous?.stats?.heldAt ? { heldAt: previous.stats.heldAt } : previous?.lastCheckAt ? { heldAt: previous.lastCheckAt } : {}) }
        }
        const newest = await newestModified(creds, rule.doctype)
        const since = stored !== undefined && stored !== fingerprint ? null : (previous?.cursor ?? null)
        if (since === null && newest !== null) {
            // A rule the check has never pulled. It does not pull more than FIRST_PULL_LIMIT records on its own: a rule whose filters are wider than
            // its owner meant would otherwise fill the site's catalogue before anyone saw it. It says so instead, and waits. The owner confirms by
            // running the rule's backfill (saving it with "Backfill on save" ticked): from then on the check only follows what changes.
            const sameRule = stored === undefined || stored === fingerprint
            const held = sameRule ? previous?.stats?.held : undefined
            // A hold written before the time was kept has no `heldAt`: the time of its last check stands in for it, and is kept from then on.
            const heldAt = sameRule ? (previous?.stats?.heldAt ?? (typeof held === 'number' ? (previous?.lastCheckAt ?? undefined) : undefined)) : undefined
            if (typeof held === 'number') carried = { held, ...(heldAt ? { heldAt } : {}) }
            const lastBackfillAt = (rule as { lastBackfillAt?: string | null }).lastBackfillAt
            const confirmed = typeof held === 'number' && Boolean(lastBackfillAt) && Boolean(heldAt) && new Date(String(lastBackfillAt)).getTime() > new Date(String(heldAt)).getTime()
            // A confirmed rule is not simply started from "now": what changed in ERPNext between the owner's backfill and this check would never be pulled. It
            // is pulled here, in full and in the ordinary way (a pull writes the same records the same way, so it is safe to repeat), and the cursor
            // moves to the newest change only once that has succeeded.
            if (!confirmed) {
                const count = await countMatching(creds, rule)
                if (count > FIRST_PULL_LIMIT) {
                    await put({ state: 'failed', message: `Held: the first pull would cover more than ${FIRST_PULL_LIMIT} ${rule.doctype} records, so nothing was written. Check this rule's filters. If it is right, run its backfill (save the rule with "Backfill on save" ticked) to pull them on purpose.`, stats: { held: count, heldAt: carried.heldAt ?? now.toISOString() } })
                    return 'failed'
                }
            }
        }
        if (newest === null || (since !== null && newest <= since)) {
            await put({ state: 'ok', message: newest === null ? 'ERPNext has no records of this type yet.' : 'Nothing has changed in ERPNext since the last check.', cursor: newest ?? since, stats: { pulled: 0 } })
            return 'ok'
        }
        const stats = await backfillSyncRule(req, ruleSince(rule, since), creds, (level, message, meta) => {
            if (level === 'error') payload.logger.error({ ...meta }, `[erpSyncCheck] ${message}`)
        })
        if (stats.failed > 0) {
            // Pulled, but some records were refused by the target collection. The cursor stays, so the next check tries the same records again.
            // What a hold carried (and the owner's backfill confirmed) is kept: a retry must find the confirmation again, not a rule that has never been held.
            await put({ state: 'failed', message: `${stats.failed} of ${stats.pulled} record(s) could not be written: ${stats.errors.join(' | ')}`, stats: { ...stats, ...carried } })
            return 'failed'
        }
        await put({ state: 'ok', message: `Up to date: ${stats.pulled} changed record(s) pulled (${stats.created} new, ${stats.updated} updated).`, cursor: newest, stats: { ...stats } })
        return 'ok'
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        payload.logger.error({ err: error }, `[erpSyncCheck] ${label} (site ${siteId}) failed`)
        await put({ state: 'failed', message, stats: carried }).catch((e) => payload.logger.error({ err: e }, '[erpSyncCheck] could not record the failure'))
        return 'failed'
    }
}

/**
 * One rule of one site, from asking for the connection to recording the result. The connection is asked for rule by rule, not once for the site: an
 * OAuth token is renewed as it nears its end, and a site's rules can take longer than the token had left when the first one started.
 */
async function checkSiteRule(req: PayloadRequest, rule: ERPNextSyncRule & { id: number | string }, siteSlug: string | undefined, connected: boolean, siteId: number | string, now: Date): Promise<ErpSyncCheckState> {
    const { payload } = req
    const key = `rule:${rule.id}`
    // A result that never reached ERPNext keeps what the last real check recorded: its rule fingerprint and any hold.
    const unchecked = async (state: 'skipped' | 'failed', message: string): Promise<ErpSyncCheckState> => {
        const stats = (await previousRow(payload, siteId, key))?.stats ?? undefined
        // Said on the rule, so the last (now untrue) "up to date" does not stay in place.
        await record(payload, siteId, key, `${rule.doctype} → ${rule.targetCollection}`, { state, message: message.slice(0, 1000), stats }, now)
        return state
    }
    if (!connected || !siteSlug) return unchecked('skipped', 'This site has no active ERPNext connection, so nothing was checked.')
    let creds: ERPNextCredentials | null
    try {
        creds = await getCredentials(payload, siteSlug, req)
    } catch (error) {
        payload.logger.error({ err: error }, `[erpSyncCheck] the ERPNext connection of site ${siteId} could not be read`)
        return unchecked('failed', `The ERPNext connection of this site could not be read, so nothing was checked: ${error instanceof Error ? error.message : String(error)}`)
    }
    // The site HAS a connection and it gave nothing to sign in with: that is a failure, not a site without ERPNext.
    if (!creds) return unchecked('failed', 'The ERPNext connection of this site could not be used, so nothing was checked. The CMS log says why. If its token has ended, connect the site to ERPNext again.')
    return checkRule(req, rule, creds, siteId, now)
}

/** The key the order check is recorded under (collections/ErpSyncChecks.ts). */
const ORDER_CHECK_KEY = 'orders'

/** Records the order check for one site, as the shop counts it, and returns how many orders are stuck. A server with no shop has no orders to check. */
export async function checkOrders(payload: Payload, siteId: number | string, now: Date): Promise<number> {
    // Asked for no site in particular: an order placed before a site switched the shop off is still one that did not arrive.
    const countStale = shopCapability('commerce.staleErpOrders')
    if (!countStale) return 0
    const stuck = await countStale(payload, siteId, new Date(now.getTime() - ORDER_GRACE_MS).toISOString())
    await record(
        payload,
        siteId,
        ORDER_CHECK_KEY,
        'Orders reaching ERPNext',
        stuck === 0
            ? { state: 'ok', message: 'Every order older than fifteen minutes has reached ERPNext.' }
            : { state: 'failed', message: `${stuck} order(s) older than fifteen minutes have not reached ERPNext (status Pending or Failed). They are not re-sent automatically; open the order and use its ERPNext action, or fix the order workflow.`, stats: { stuck } },
        now,
    )
    return stuck
}

/**
 * A connection marked "disconnected" or "untested" is asked once more, with the credentials the plugin holds (an expired login is renewed on the way), and marked "connected"
 * when it answers. A restart of the CMS can make a call fail at that moment and mark a connection "disconnected", and nothing else marks it "connected" again. A connection that
 * is already "connected" is left alone: the plugin's own calls mark it "disconnected" when they fail. A connection that does not answer stays as it is, and the next check
 * (ten minutes on) asks again. `works` is what a call to the site's ERPNext is: tried here without one.
 */
export async function healConnections(
    req: PayloadRequest,
    configs: Array<Record<string, unknown>>,
    works?: (siteSlug: string) => Promise<boolean>,
): Promise<number> {
    const { payload } = req
    const stale = configs.filter((doc) => doc.connectionStatus !== 'connected')
    const connections: Array<{ id: number | string; siteSlug: string; status?: ErpConnectionStatus }> = []
    for (const doc of stale) {
        const siteId = idOf(doc.site)
        if (siteId === null) continue
        const site = (await payload.findByID({ collection: 'sites', id: siteId, depth: 0, overrideAccess: true, disableErrors: true, select: { slug: true } as never })) as { slug?: string } | null
        if (site?.slug) connections.push({ id: doc.id as number | string, siteSlug: site.slug, status: doc.connectionStatus as ErpConnectionStatus | undefined })
    }
    const results = await reconnectErpnext(connections, {
        attempts: 1,
        works:
            works ??
            (async (siteSlug) => {
                const creds = await getCredentials(payload, siteSlug, req)
                if (!creds) return false
                const response = await erpFetch(`${creds.url}/api/method/frappe.auth.get_logged_user`, { headers: authHeaders(creds), signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) })
                return response.ok
            }),
        // The write is only the status: it must not start the company fetch that an admin's own save starts.
        setStatus: async (id, status) => {
            // Only good news is written here: a connection that fails is marked by the call that failed, which also says so to the site's workflows.
            if (status !== 'connected') return
            await payload.update({ collection: 'erpnext-config' as CollectionSlug, id, data: { connectionStatus: status } as never, overrideAccess: true, depth: 0, context: { skipAutoFetch: true } })
        },
    })
    return results.filter((r) => r.changed).length
}

/** Every document of a collection that matches, read a page at a time until the last page: a limit would silently leave out whatever lies past it. */
async function findAll(payload: Payload, collection: CollectionSlug, where: Record<string, unknown>): Promise<Array<Record<string, unknown>>> {
    const all: Array<Record<string, unknown>> = []
    for (let page = 1; ; page += 1) {
        const result = await payload.find({ collection, where: where as never, limit: PAGE_SIZE, page, depth: 0, overrideAccess: true, sort: 'id' })
        all.push(...(result.docs as unknown as Array<Record<string, unknown>>))
        if (!result.hasNextPage) return all
    }
}

/**
 * One run of the check over every site that has an active sync rule or an ERPNext connection. Safe to run at any time: a run that finds another
 * one in progress does nothing. `siteIds` limits a run to those sites (a test uses it to stay inside its own fixture); the scheduled job leaves it
 * out, and the run then covers every site.
 *
 * The run holds a claim with an owner and renews it as it goes (rules are checked one after another and a slow ERPNext can make a run outlast the
 * lease): a run that finds its claim gone stops, and only ever gives back a claim that is still its own.
 */
export async function runErpSyncCheck(req: PayloadRequest, now: Date = new Date(), options: { siteIds?: Array<number | string> } = {}): Promise<ErpSyncCheckTotals> {
    const { payload } = req
    const totals: ErpSyncCheckTotals = { rules: 0, ok: 0, failed: 0, skipped: 0, staleOrders: 0 }
    const owner = await claimOwned(payload, CHECK_CLAIM_KEY, { ttlMs: CHECK_CLAIM_TTL_MS })
    if (!owner) {
        payload.logger.info('[erpSyncCheck] another check is still running; this one stands down')
        return totals
    }
    // False when the claim is no longer this run's: the run stops rather than work on beside the run that took over.
    const stillMine = async (): Promise<boolean> => {
        try {
            const mine = await renewOwned(payload, CHECK_CLAIM_KEY, owner, CHECK_CLAIM_TTL_MS)
            if (!mine) payload.logger.warn('[erpSyncCheck] this check lost its claim (it ran past its lease); stopping so it does not run beside the next one')
            return mine
        } catch (error) {
            payload.logger.error({ err: error }, '[erpSyncCheck] could not renew the claim; stopping so it does not run beside the next one')
            return false
        }
    }
    try {
        const scope = options.siteIds ? { site: { in: options.siteIds } } : null
        const rules = await findAll(payload, SYNC_RULES, { and: [{ isActive: { equals: true } }, ...(scope ? [scope] : [])] })
        const bySite = new Map<number | string, Array<ERPNextSyncRule & { id: number | string }>>()
        for (const doc of rules) {
            const siteId = idOf(doc.site)
            if (siteId === null) continue
            const list = bySite.get(siteId) ?? []
            list.push(doc as unknown as ERPNextSyncRule & { id: number | string })
            bySite.set(siteId, list)
        }

        // A site with an ERPNext connection but no rules still sends orders, so its orders are checked too.
        const configs = await findAll(payload, 'erpnext-config' as CollectionSlug, { and: [{ isActive: { equals: true } }, ...(scope ? [scope] : [])] })
        for (const doc of configs) {
            const siteId = idOf(doc.site)
            if (siteId !== null && !bySite.has(siteId)) bySite.set(siteId, [])
        }

        await healConnections(req, configs).catch((error) => payload.logger.error({ err: error }, '[erpSyncCheck] the status of the connections could not be put right'))

        let lostClaim = false
        for (const [siteId, siteRules] of bySite) {
            if (!(await stillMine())) break
            // One site's trouble (a rule that cannot be recorded, a database error) is that site's: it is logged and counted as a failure, and the sites after it are still checked.
            try {
                totals.rules += siteRules.length
                const site = (await payload.findByID({ collection: 'sites', id: siteId, depth: 0, overrideAccess: true, disableErrors: true, select: { slug: true } as never })) as { slug?: string } | null
                const connected = configs.some((doc) => idOf(doc.site) === siteId)
                for (const rule of siteRules) {
                    if (!(await stillMine())) {
                        lostClaim = true
                        break
                    }
                    totals[await checkSiteRule(req, rule, site?.slug, connected, siteId, now)] += 1
                }
                if (lostClaim) break
                // The order check reads this CMS's own orders and needs nothing from ERPNext, so a site whose connection is down still has it.
                totals.staleOrders += await checkOrders(payload, siteId, now)
            } catch (error) {
                totals.failed += 1
                payload.logger.error({ err: error }, `[erpSyncCheck] site ${siteId} could not be checked; going on with the next`)
            }
        }
        payload.logger.info(`[erpSyncCheck] ${JSON.stringify(totals)}`)
        return totals
    } finally {
        await releaseOwned(payload, CHECK_CLAIM_KEY, owner).catch((error) => payload.logger.error({ err: error }, '[erpSyncCheck] could not give back the claim; the next check waits until it lapses'))
    }
}
