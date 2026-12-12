import { randomBytes } from 'node:crypto'

import type { CollectionSlug, PayloadRequest } from 'payload'
import { platform } from 'opscms-sdk'

import { authHeaders, getCredentials } from '../connection'
import { erpFetchFields, type ERPNextSyncRule } from '../sync/transforms'
import type { ERPNextCredentials } from '../types'
import { erpFetch, privateErpUrlsAllowed } from '../utils/network'
import type { ErpWebhookEvent, ErpWebhookPlan, ErpWebhookSetupResult, ErpWebhookState, ErpWebhookStatus } from './types'

/**
 * Sets up, in ERPNext, the webhooks that tell this CMS the moment a record a sync rule covers is saved or deleted, so a change reaches the site
 * without waiting for the ten-minute check (which stays, in case a delivery is lost).
 *
 * For each active sync rule of the site: one webhook on `on_update` (a save, a new record included) and one on `on_trash` (a delete) and, when the rule's
 * DocType is submittable (a Sales Order), one on `on_cancel` and one on `on_update_after_submit` (ERPNext refuses those two on any other DocType), posting
 * `{ event, doctype, data }` to /api/erpnext-sync?site=<slug>, signed with a secret the CMS made and keeps (encrypted) on the site's ERPNext
 * connection. The webhook carries only the fields the rule uses, and ERPNext only sends the records the rule's filters accept (those filters are
 * turned into the webhook's condition), because the receiver applies a rule to whatever arrives.
 */

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/
const TIMEOUT_MS = 20_000

/** A value as a Jinja literal, or null when it is not one this can write safely. */
export function jinjaLiteral(value: unknown): string | null {
    if (typeof value === 'string') return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\r\n]/g, ' ')}"`
    if (typeof value === 'number' && Number.isFinite(value)) return String(value)
    if (typeof value === 'boolean') return value ? 'True' : 'False'
    return null
}

const ORDERING: ReadonlySet<string> = new Set(['>', '<', '>=', '<='])
const OPERATORS: Record<string, string> = { '=': '==', '!=': '!=', '>': '>', '<': '<', '>=': '>=', '<=': '<=' }

/** One filter of a rule: the field (as written), the operator (as written) and the value. */
type FilterEntry = { field: unknown; op: string; value: unknown }

/**
 * A rule's filters as a plain list of entries, however they were written (a list, the same as text, a list written as an object with the positions as its keys, or a
 * field -> value object). `unreadable` is set for text that is not JSON; `unparsed` lists the entries that are not a filter at all: a constraint that cannot be read is never
 * dropped (that would widen the rule), so each caller refuses on it.
 */
/** A list written as an object keyed by position (`{"0": "a", "1": "b"}`) is that list; anything else is returned as it is. */
function listOfPositions(value: unknown): unknown {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value
    const keys = Object.keys(value as Record<string, unknown>)
    if (keys.length === 0 || !keys.every((k) => /^\d+$/.test(k))) return value
    return keys.sort((a, b) => Number(a) - Number(b)).map((k) => (value as Record<string, unknown>)[k])
}

function filterEntries(filters: unknown): { entries: FilterEntry[]; unreadable: string | null; unparsed: string[] } {
    let parsed: unknown = filters
    if (typeof filters === 'string') {
        try {
            parsed = filters.trim() ? JSON.parse(filters) : []
        } catch {
            return { entries: [], unreadable: filters.slice(0, 80), unparsed: [] }
        }
    }
    // A list written as an object keyed by position (`{"0": ["f", "=", "v"]}`) is that list, and so is each entry of it (`{"0": "f", "1": "=", "2": "v"}`).
    parsed = listOfPositions(parsed)
    // A plain object of field → value (or field → [operator, value]) is the other way a rule's filters are written: it becomes the same [field, operator, value] list.
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        parsed = Object.entries(parsed as Record<string, unknown>).map(([field, value]) => (Array.isArray(value) && value.length === 2 && typeof value[0] === 'string' ? [field, value[0], value[1]] : [field, '=', value]))
    }
    if (!Array.isArray(parsed)) return { entries: [], unreadable: parsed == null ? null : JSON.stringify(parsed).slice(0, 80), unparsed: [] }
    const entries: FilterEntry[] = []
    const unparsed: string[] = []
    for (const written of parsed) {
        const entry = listOfPositions(written)
        if (!Array.isArray(entry) || entry.length < 3) {
            unparsed.push(JSON.stringify(entry).slice(0, 80))
            continue
        }
        // A four-part filter starts with the DocType's name: the field follows it.
        const [field, op, value] = entry.length >= 4 ? entry.slice(1) : entry
        entries.push({ field, op: String(op), value })
    }
    return { entries, unreadable: null, unparsed }
}

/**
 * A rule's filters (a list of [field, operator, value], or the same as text) as the condition of a webhook: `doc.item_group == "Adun" and
 * doc.has_variants == 0`. Filters it cannot express are listed in `skipped` rather than guessed at.
 */
export function conditionFromFilters(filters: unknown): { condition: string | null; skipped: string[] } {
    const { entries, unreadable, unparsed } = filterEntries(filters)
    if (unreadable !== null) return { condition: null, skipped: [unreadable] }
    const parts: string[] = []
    // An entry that is not a filter is listed as one that cannot be written as a condition, so the webhook is refused for the rule (never made without it).
    const skipped: string[] = [...unparsed]
    for (const { field, op, value } of entries) {
        const text = `${String(field)} ${op} ${JSON.stringify(value)}`
        if (typeof field !== 'string' || !IDENTIFIER.test(field)) {
            skipped.push(text)
            continue
        }
        const operator = op.toLowerCase()
        if (OPERATORS[operator]) {
            const literal = jinjaLiteral(value)
            if (literal === null) skipped.push(text)
            // An unset Date (or number) field reaches the condition as None, and ordering None against a value raises an error in ERPNext, so the webhook would fail instead of staying quiet: ordering comparisons name the unset case, and are false for it.
            else if (ORDERING.has(operator)) parts.push(`(doc.${field} is not None and doc.${field} ${OPERATORS[operator]} ${literal})`)
            else parts.push(`doc.${field} ${OPERATORS[operator]} ${literal}`)
        } else if ((operator === 'in' || operator === 'not in') && Array.isArray(value)) {
            const literals = value.map(jinjaLiteral)
            if (literals.some((l) => l === null)) skipped.push(text)
            else parts.push(`doc.${field} ${operator} [${literals.join(', ')}]`)
        } else if (operator === 'is' && (value === 'set' || value === 'not set')) {
            parts.push(value === 'set' ? `doc.${field}` : `not doc.${field}`)
        } else {
            skipped.push(text)
        }
    }
    return { condition: parts.length > 0 ? parts.join(' and ') : null, skipped }
}

/** The fields the rule's filters read: the webhook sends them too, so the receiver can apply the filters again to what arrives. */
export function filterFields(filters: unknown): string[] {
    const fields = new Set<string>()
    for (const { field } of filterEntries(filters).entries) if (typeof field === 'string' && IDENTIFIER.test(field)) fields.add(field)
    return [...fields]
}

/** ERPNext sends a checkbox as 0 or 1 and a rule may be written with true or false: both are compared as the numbers. */
const comparable = (value: unknown): string => String(typeof value === 'boolean' ? (value ? 1 : 0) : value)
/** What ERPNext (Python) takes for set: not unset, not empty, not zero. */
const isSet = (value: unknown): boolean => !(value === undefined || value === null || value === '' || value === 0 || value === false)

/**
 * Whether what a delivery carries is still accepted by the rule's filters NOW. The webhook's own condition was written when the webhooks were set up; a rule changed since
 * (or a delivery that was held up and sent late) is judged here by the filters as they are today. A filter whose field the delivery does not carry (a webhook made before
 * the field was added) cannot be judged and is not held against it, and a filter that cannot be written as a condition is not applied (as in the webhook).
 */
export function filtersAccept(filters: unknown, data: Record<string, unknown>): { accepted: true } | { accepted: false; filter: string } {
    const parsed = filterEntries(filters)
    // Filters that cannot be read are not "no filters": nothing is accepted on the strength of a constraint that is not understood.
    if (parsed.unreadable !== null) return { accepted: false, filter: `unreadable filters (${parsed.unreadable})` }
    if (parsed.unparsed.length > 0) return { accepted: false, filter: `unreadable filter (${parsed.unparsed[0]})` }
    for (const { field, op, value } of parsed.entries) {
        if (typeof field !== 'string' || !IDENTIFIER.test(field) || !(field in data)) continue
        const have = data[field]
        const operator = op.toLowerCase()
        let ok = true
        if (operator === '=') ok = comparable(have ?? '') === comparable(value ?? '')
        else if (operator === '!=') ok = comparable(have ?? '') !== comparable(value ?? '')
        else if (ORDERING.has(operator)) {
            if (have === null || have === undefined || have === '') ok = false
            else {
                const numeric = Number.isFinite(Number(have)) && Number.isFinite(Number(value))
                const a = numeric ? Number(have) : String(have)
                const b = numeric ? Number(value) : String(value)
                ok = operator === '>' ? a > b : operator === '<' ? a < b : operator === '>=' ? a >= b : a <= b
            }
        } else if ((operator === 'in' || operator === 'not in') && Array.isArray(value)) {
            const inside = value.some((v) => comparable(v) === comparable(have ?? ''))
            ok = operator === 'in' ? inside : !inside
        } else if (operator === 'is' && (value === 'set' || value === 'not set')) {
            ok = value === 'set' ? isSet(have) : !isSet(have)
        }
        if (!ok) return { accepted: false, filter: `${field} ${op} ${JSON.stringify(value)}` }
    }
    return { accepted: true }
}

/**
 * The webhook's body template: the receiver's `{ event, doctype, data }`, with the fields the rule uses. A rule that moves a status (a status field and
 * status mappings) is read by the receiver from ERPNext's own `status`, so that is always in the body for it, whether or not the rule's mappings name it; so are `modified`
 * and the fields its filters read.
 */
export function webhookJson(rule: ERPNextSyncRule & { statusMappings?: unknown[] | null }, event: ErpWebhookEvent): string {
    const movesStatus = Boolean(rule.statusField) && Array.isArray(rule.statusMappings) && rule.statusMappings.length > 0
    // A rule that moves a status also asks for ERPNext's own `modified` (so an older delivery arriving late can be told from the newest one) and for the fields its filters read
    // (so the receiver can apply the filters to what arrives, as they are when it arrives).
    const fields = Array.from(new Set(['name', ...erpFetchFields(rule), ...(movesStatus ? ['status', 'modified', ...filterFields(rule.filters)] : [])])).filter((field) => IDENTIFIER.test(field))
    const data = fields.map((field) => `    "${field}": {{ doc.${field} | tojson }}`).join(',\n')
    return `{\n  "event": "${event}",\n  "doctype": ${JSON.stringify(rule.doctype)},\n  "data": {\n${data}\n  }\n}`
}

/** The events every DocType has, and the two only a submittable one can have. */
const SAVE_EVENTS: ErpWebhookEvent[] = ['on_update', 'on_trash']
/** A rule that only updates records that exist (its "update only" option): it makes nothing new and deletes nothing. */
const isUpdateOnly = (rule: unknown): boolean => (rule as { updateOnly?: unknown } | null)?.updateOnly === true
const SUBMIT_EVENTS: ErpWebhookEvent[] = ['on_cancel', 'on_update_after_submit']

/**
 * The webhooks the active rules need: every rule has its own, a save and a delete (and, for a submittable DocType, a cancellation and a change after
 * submit), with its own filters as the condition and its own id in the address.
 *
 * A rule with a filter that cannot be written as a condition gets NO webhook: the receiver applies a rule to whatever arrives, so a webhook that
 * sent records the rule's filters exclude would write them anyway (a status-only Sales Order rule would move the status of every order). Such a
 * rule is listed by `rulesWithoutCondition` and is followed by the ten-minute check, which does apply every filter.
 */
export function planWebhooks(rules: Array<ERPNextSyncRule & { id?: number | string; label?: string }>, submittable: ReadonlySet<string> = new Set()): ErpWebhookPlan[] {
    const plans: ErpWebhookPlan[] = []
    for (const rule of rules) {
        if (!rule.doctype) continue
        const { condition, skipped } = conditionFromFilters(rule.filters)
        if (skipped.length > 0) continue
        // A rule that only updates records that exist deletes nothing, so it has no webhook for a deletion.
        const base = isUpdateOnly(rule) ? SAVE_EVENTS.filter((e) => e !== 'on_trash') : SAVE_EVENTS
        const events = submittable.has(rule.doctype) ? [...base, ...SUBMIT_EVENTS] : base
        for (const docevent of events) plans.push({ ruleId: rule.id ?? null, ruleLabel: rule.label ?? String(rule.id ?? rule.doctype), doctype: rule.doctype, docevent, condition, json: webhookJson(rule, docevent), skipped })
    }
    return plans
}

/** The rules that cannot have a webhook because ERPNext cannot apply one of their filters, with the filters it cannot apply. */
export function rulesWithoutCondition(rules: Array<ERPNextSyncRule & { id?: number | string; label?: string }>): Array<{ ruleId: number | string | null; ruleLabel: string; doctype: string; skipped: string[] }> {
    const out: Array<{ ruleId: number | string | null; ruleLabel: string; doctype: string; skipped: string[] }> = []
    for (const rule of rules) {
        if (!rule.doctype) continue
        const { skipped } = conditionFromFilters(rule.filters)
        if (skipped.length > 0) out.push({ ruleId: rule.id ?? null, ruleLabel: rule.label ?? String(rule.id ?? rule.doctype), doctype: rule.doctype, skipped })
    }
    return out
}

/** Which of these DocTypes are submittable, asked of ERPNext (a submittable DocType has the cancellation and change-after-submit events). Throws when ERPNext does not answer. */
export async function submittableDoctypes(creds: ERPNextCredentials, doctypes: string[]): Promise<Set<string>> {
    const names = Array.from(new Set(doctypes))
    if (names.length === 0) return new Set()
    const filters = encodeURIComponent(JSON.stringify([['name', 'in', names], ['is_submittable', '=', 1]]))
    const found = await erp(creds, 'GET', `/api/resource/DocType?fields=${encodeURIComponent('["name"]')}&filters=${filters}&limit_page_length=0`)
    if (found.status !== 200) throw new Error(`ERPNext answered ${found.status} when asked which DocTypes are submittable`)
    return new Set(((found.body.data as Array<{ name?: string }> | undefined) ?? []).map((d) => d.name).filter((n): n is string => typeof n === 'string'))
}

type Call = { status: number; body: Record<string, unknown> }
async function erp(creds: ERPNextCredentials, method: string, path: string, body?: unknown): Promise<Call> {
    const res = await erpFetch(`${creds.url}${path}`, { method, headers: authHeaders(creds), ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(TIMEOUT_MS) })
    return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown> }
}

/**
 * The name a webhook has in ERPNext. This ERPNext asks for a name when a Webhook is made (its name is typed, not generated), and a name that says
 * which site, DocType and event it is for tells the person looking in ERPNext's Webhook list exactly what each one is.
 */
const EVENT_WORDS: Record<string, string> = { on_update: 'when saved', on_trash: 'when deleted', on_cancel: 'when cancelled', on_update_after_submit: 'when changed after submit' }

export const webhookName = (siteSlug: string, ruleLabel: string, docevent: string, ruleId: number | string | null = null): string => {
    const head = `OpsCMS ${siteSlug}: `
    // What tells one webhook from another (the rule and the event) is never cut: only the rule's own label gives way to the 140 characters ERPNext allows.
    const tail = `${ruleId === null ? '' : ` [rule ${ruleId}]`} (${EVENT_WORDS[docevent] ?? docevent})`
    return `${head}${ruleLabel.slice(0, Math.max(0, 140 - head.length - tail.length))}${tail}`.slice(0, 140)
}

/** Creates the planned webhooks in ERPNext, or brings up to date the ones already there (found by their name, else by the rule's address and the event, so renaming a rule or moving the CMS does not leave a second one). */
export async function ensureWebhooks(creds: ERPNextCredentials, plans: ErpWebhookPlan[], urlFor: string | ((plan: ErpWebhookPlan) => string), secret: string, siteSlug = 'site'): Promise<ErpWebhookSetupResult['webhooks']> {
    const results: ErpWebhookSetupResult['webhooks'] = []
    for (const plan of plans) {
        const url = typeof urlFor === 'string' ? urlFor : urlFor(plan)
        const doc = {
            webhook_doctype: plan.doctype,
            webhook_docevent: plan.docevent,
            enabled: 1,
            condition: plan.condition ?? '',
            request_url: url,
            request_method: 'POST',
            request_structure: 'JSON',
            webhook_json: plan.json,
            enable_security: 1,
            webhook_secret: secret,
            timeout: 10,
        }
        try {
            const name = webhookName(siteSlug, plan.ruleLabel, plan.docevent, plan.ruleId)
            const lookup = async (conditions: unknown[][]): Promise<string | undefined> => {
                const found = await erp(creds, 'GET', `/api/resource/Webhook?fields=${encodeURIComponent('["name"]')}&filters=${encodeURIComponent(JSON.stringify(conditions))}&limit_page_length=1`)
                if (found.status !== 200) throw new Error(`ERPNext answered ${found.status} when looking for the webhook`)
                return ((found.body.data as Array<{ name?: string }> | undefined) ?? [])[0]?.name
            }
            // By its name first, whatever address it has now (it is updated to the current one); then by the rule's own address and event.
            const existing = (await lookup([['name', '=', name], ['webhook_doctype', '=', plan.doctype], ['webhook_docevent', '=', plan.docevent]])) ?? (await lookup([['webhook_doctype', '=', plan.doctype], ['webhook_docevent', '=', plan.docevent], ['request_url', '=', url]]))
            const written = existing ? await erp(creds, 'PUT', `/api/resource/Webhook/${encodeURIComponent(existing)}`, doc) : await erp(creds, 'POST', '/api/resource/Webhook', { ...doc, name })
            if (written.status !== 200 && written.status !== 201) throw new Error(`ERPNext answered ${written.status}: ${String(written.body.exception ?? written.body._server_messages ?? '').slice(0, 160)}`)
            results.push({ doctype: plan.doctype, docevent: plan.docevent, rule: plan.ruleLabel, ruleId: plan.ruleId, action: existing ? 'updated' : 'created', skipped: plan.skipped })
        } catch (error) {
            results.push({ doctype: plan.doctype, docevent: plan.docevent, rule: plan.ruleLabel, ruleId: plan.ruleId, action: 'failed', error: error instanceof Error ? error.message : String(error), skipped: plan.skipped })
        }
    }
    return results
}

/**
 * Switches off, in ERPNext, every webhook that carries this address (the ones an earlier setup made for a rule whose filters ERPNext cannot apply, or that
 * has since been given such a filter). Switched off, not deleted: nothing is lost, and setting up again after the filter is fixed turns them back on.
 * Returns how many were switched off. Throws when ERPNext does not answer.
 */
export async function disableWebhooksAt(creds: ERPNextCredentials, requestUrl: string): Promise<number> {
    const found = await erp(creds, 'GET', `/api/resource/Webhook?fields=${encodeURIComponent('["name","enabled"]')}&filters=${encodeURIComponent(JSON.stringify([['request_url', '=', requestUrl]]))}&limit_page_length=0`)
    if (found.status !== 200) throw new Error(`ERPNext answered ${found.status} when looking for the webhooks to switch off`)
    let off = 0
    for (const hook of (found.body.data as Array<{ name?: string; enabled?: unknown }> | undefined) ?? []) {
        if (!hook.name || hook.enabled === 0 || hook.enabled === false) continue
        const written = await erp(creds, 'PUT', `/api/resource/Webhook/${encodeURIComponent(hook.name)}`, { enabled: 0 })
        if (written.status !== 200) throw new Error(`ERPNext answered ${written.status} when switching off ${hook.name}`)
        off += 1
    }
    return off
}

/**
 * The site's ERPNext credentials: none when it has no working connection, and what went wrong when they could not be read at all, so that a
 * fault in the CMS is not reported to the person as a connection they should set up again.
 */
async function siteCredentials(req: PayloadRequest, siteSlug: string): Promise<{ creds: ERPNextCredentials } | { creds: null; error: string }> {
    try {
        const creds = await getCredentials(req.payload, siteSlug, req)
        return creds ? { creds } : { creds: null, error: 'This site has no working ERPNext connection.' }
    } catch (error) {
        req.payload.logger.error({ err: error }, `[erpWebhooks] the ERPNext connection of ${siteSlug} could not be read`)
        return { creds: null, error: `The ERPNext connection of this site could not be read: ${error instanceof Error ? error.message : String(error)}` }
    }
}

/** The address ERPNext posts to for one sync rule of a site: the rule's id is in it, so a delivery is applied to that rule only. */
export const receiverUrl = (siteSlug: string, ruleId: number | string): string => `${(process.env.PAYLOAD_PUBLIC_SERVER_URL ?? '').replace(/\/+$/, '')}/api/erpnext-rule-sync?site=${encodeURIComponent(siteSlug)}&rule=${encodeURIComponent(String(ruleId))}`

/**
 * The whole setup for one site: its connection, its secret (made now if it has none, kept encrypted on the connection) and its webhooks.
 * The caller has already decided the person may do this for this site.
 */
export async function setupErpWebhooks(req: PayloadRequest, siteId: number | string, onlyRule?: number | string): Promise<ErpWebhookSetupResult> {
    const { payload } = req
    const fail = (error: string, url = ''): ErpWebhookSetupResult => ({ ok: false, url, newSecret: false, webhooks: [], error })
    const site = (await payload.findByID({ collection: 'sites', id: siteId, depth: 0, overrideAccess: true, disableErrors: true, select: { slug: true } as never })) as { slug?: string } | null
    if (!site?.slug) return fail('That site does not exist.')
    // ERPNext must be able to reach the address over https (a development setting allows the plain address of a stand-in).
    const sample = receiverUrl(site.slug, 0)
    const url = sample.slice(0, sample.indexOf('/api/'))
    const plainAllowed = privateErpUrlsAllowed()
    if (!sample.startsWith('https://') && !(plainAllowed && sample.startsWith('http://'))) return fail('The CMS has no public https address configured, so ERPNext would have nowhere to send to.', url)

    const connection = await siteCredentials(req, site.slug)
    if (!connection.creds) return fail(connection.error, url)
    const { creds } = connection

    const rules = await payload.find({ collection: 'erpnext-sync-rules' as CollectionSlug, where: { and: [{ site: { equals: siteId } }, { isActive: { equals: true } }] } as never, limit: 100, pagination: false, depth: 0, overrideAccess: true })
    const wanted = (rules.docs as unknown as Array<ERPNextSyncRule & { id: number | string }>).filter((r) => onlyRule === undefined || String(r.id) === String(onlyRule))
    const refused = rulesWithoutCondition(wanted)
    let submittable: Set<string>
    try {
        submittable = await submittableDoctypes(creds, wanted.map((r) => r.doctype))
    } catch (error) {
        return fail(error instanceof Error ? error.message : 'ERPNext could not be asked about its DocTypes.', url)
    }
    const plans = planWebhooks(wanted, submittable)
    // A whole-site setup always has the lead-conversion webhook to make, so a site with no active rule is not an error; one rule's page with no active rule is.
    if (plans.length === 0 && refused.length === 0 && onlyRule !== undefined) return fail('That sync rule is not active, so there is nothing to set up for it.', url)

    // The secret is made once per connection, under a lock: two setups at the same moment (two admins, a double click, two workers) would otherwise each
    // make a secret, the later write would win in the CMS, and the webhooks the earlier one installed in ERPNext would then fail their signature for good.
    // Inside the lock the connection is read again, so a second setup finds and uses the first one's secret.
    let newSecret = false
    let secret = ''
    try {
        const outcome = await platform().locks.withLock(payload, `erp-webhook-secret:${siteId}`, async () => {
            const configs = await payload.find({ collection: 'erpnext-config' as CollectionSlug, where: { and: [{ site: { equals: siteId } }, { isActive: { equals: true } }] } as never, limit: 1, depth: 0, overrideAccess: true, context: { preventMasking: true } })
            const config = configs.docs[0] as unknown as { id: number | string; webhookSecret?: string } | undefined
            if (!config) return { error: 'This site has no active ERPNext connection.' } as const
            const stored = typeof config.webhookSecret === 'string' ? config.webhookSecret : ''
            if (stored && !stored.startsWith('enc:')) return { secret: stored, fresh: false } as const
            const made = randomBytes(32).toString('hex')
            // Stored before ERPNext is told, so a delivery that arrives straight away can already be verified.
            await payload.update({ collection: 'erpnext-config' as CollectionSlug, id: config.id, data: { webhookSecret: made } as never, overrideAccess: true, context: { skipActivityLog: true, skipWorkflows: true } })
            return { secret: made, fresh: true } as const
        }, { ttlMs: 30_000, waitMs: 25_000 })
        if (outcome.error !== undefined || outcome.secret === undefined) return fail(outcome.error ?? 'This site has no active ERPNext connection.', url)
        secret = outcome.secret
        newSecret = outcome.fresh === true
    } catch (error) {
        return fail(`Another setup for this site is in progress; try again in a moment (${error instanceof Error ? error.message : 'busy'}).`, url)
    }
    const webhooks = await ensureWebhooks(creds, plans, (plan) => receiverUrl(site.slug as string, plan.ruleId ?? 0), secret, site.slug)
    // The one webhook that needs no rule: the site hears of a Lead that became a customer. Not made from a single rule's page.
    if (onlyRule === undefined) webhooks.push(await ensureLeadConversionWebhook(creds, site.slug, secret))
    for (const r of refused) {
        // No webhook for it, and any an earlier setup made (before the rule had such a filter) is switched off, so ERPNext stops sending what the rule excludes.
        let switchedOff = ''
        if (r.ruleId !== null) {
            try {
                const n = await disableWebhooksAt(creds, receiverUrl(site.slug, r.ruleId))
                if (n > 0) switchedOff = ` ${n} webhook(s) made earlier for it were switched off.`
            } catch (error) {
                switchedOff = ` The webhooks made earlier for it could not be switched off: ${error instanceof Error ? error.message : String(error)}.`
            }
        }
        webhooks.push({ doctype: r.doctype, docevent: 'all', rule: r.ruleLabel, ruleId: r.ruleId, action: 'failed', error: `ERPNext cannot apply this rule's filter(s) (${r.skipped.join('; ')}), and a webhook without them would send records the rule excludes, so none was made. The ten-minute check keeps this rule up to date.${switchedOff}`, skipped: r.skipped })
    }
    return { ok: webhooks.every((w) => w.action !== 'failed'), url, newSecret, webhooks }
}

/**
 * The webhook that tells the site a Lead became a customer. ERPNext 15 marks a Lead Converted with a direct database write, which fires no Lead webhook, but making the Customer
 * does fire one. So it is on Customer, After Insert (not On Update: that would send it again at every later save of the Customer), with the condition `doc.lead_name` (only a Customer
 * made from a Lead). It posts to the site's own address (`/api/erpnext-sync?site=<slug>`), signed with the connection's webhook secret, and the plugin reports the conversion to the
 * platform (sync/leadConversion.ts). Each site has its own, also when sites share an ERPNext.
 */
const LEAD_WEBHOOK_JSON = `{
  "event": "after_insert",
  "doctype": "Customer",
  "data": {
    "name": {{ doc.name | tojson }},
    "lead_name": {{ doc.lead_name | tojson }},
    "email_id": {{ doc.email_id | tojson }},
    "mobile_no": {{ doc.mobile_no | tojson }}
  }
}`

export const leadWebhookName = (siteSlug: string): string => `OpsCMS ${siteSlug}: Lead converted (when a Customer is made from a Lead)`
export const leadWebhookUrl = (siteSlug: string): string => `${(process.env.PAYLOAD_PUBLIC_SERVER_URL ?? '').replace(/\/+$/, '')}/api/erpnext-sync?site=${encodeURIComponent(siteSlug)}`

/** Where the site's lead-conversion webhook stands in ERPNext: found by its name, or as a Customer webhook with the site's address. Throws when ERPNext does not answer. */
async function leadWebhookState(creds: ERPNextCredentials, siteSlug: string): Promise<{ name?: string; state: ErpWebhookState }> {
    const lookup = async (conditions: unknown[][]) => {
        const found = await erp(creds, 'GET', `/api/resource/Webhook?fields=${encodeURIComponent('["name","enabled"]')}&filters=${encodeURIComponent(JSON.stringify(conditions))}&limit_page_length=0`)
        if (found.status !== 200) throw new Error(`ERPNext answered ${found.status} when looking for the lead webhook`)
        return (found.body.data as Array<{ name?: string; enabled?: unknown }> | undefined) ?? []
    }
    const rows = [...(await lookup([['name', '=', leadWebhookName(siteSlug)]])), ...(await lookup([['webhook_doctype', '=', 'Customer'], ['request_url', '=', leadWebhookUrl(siteSlug)]]))]
    return { name: rows[0]?.name, state: stateOf(rows) }
}

/** Makes the lead-conversion webhook, or brings the one that is there up to date (its address, its secret and its body). */
export async function ensureLeadConversionWebhook(creds: ERPNextCredentials, siteSlug: string, secret: string): Promise<ErpWebhookSetupResult['webhooks'][number]> {
    const rule = 'Lead converted'
    try {
        const present = await leadWebhookState(creds, siteSlug)
        const doc = {
            webhook_doctype: 'Customer',
            webhook_docevent: 'after_insert',
            enabled: 1,
            condition: 'doc.lead_name',
            request_url: leadWebhookUrl(siteSlug),
            request_method: 'POST',
            request_structure: 'JSON',
            webhook_json: LEAD_WEBHOOK_JSON,
            enable_security: 1,
            webhook_secret: secret,
            timeout: 10,
        }
        const written = present.name ? await erp(creds, 'PUT', `/api/resource/Webhook/${encodeURIComponent(present.name)}`, doc) : await erp(creds, 'POST', '/api/resource/Webhook', { ...doc, name: leadWebhookName(siteSlug) })
        if (written.status !== 200 && written.status !== 201) throw new Error(`ERPNext answered ${written.status}: ${String(written.body.exception ?? written.body._server_messages ?? '').slice(0, 160)}`)
        return { doctype: 'Customer', docevent: 'after_insert', rule, ruleId: null, action: present.name ? 'updated' : 'created', skipped: [] }
    } catch (error) {
        return { doctype: 'Customer', docevent: 'after_insert', rule, ruleId: null, action: 'failed', error: error instanceof Error ? error.message : String(error), skipped: [] }
    }
}


const stateOf = (rows: Array<{ enabled?: unknown }>): ErpWebhookState => (rows.length === 0 ? 'missing' : rows.some((r) => r.enabled === 1 || r.enabled === true) ? 'enabled' : 'disabled')

/**
 * What ERPNext has, for each DocType the site's active rules cover: the webhook for saves and the one for deletes, enabled, switched off or not there.
 * Read-only: it changes nothing in ERPNext or in the CMS.
 */
export async function webhookStatus(req: PayloadRequest, siteId: number | string): Promise<ErpWebhookStatus> {
    const { payload } = req
    const none = (error: string, url = ''): ErpWebhookStatus => ({ ok: false, url, error, doctypes: [] })
    const site = (await payload.findByID({ collection: 'sites', id: siteId, depth: 0, overrideAccess: true, disableErrors: true, select: { slug: true } as never })) as { slug?: string } | null
    if (!site?.slug) return none('That site does not exist.')
    const base = receiverUrl(site.slug, 0)
    const url = base.slice(0, base.indexOf('/api/'))
    const rules = await payload.find({ collection: 'erpnext-sync-rules' as CollectionSlug, where: { and: [{ site: { equals: siteId } }, { isActive: { equals: true } }] } as never, limit: 100, pagination: false, depth: 0, overrideAccess: true })
    const active = (rules.docs as unknown as Array<{ id: number | string; label?: string; doctype?: string; updateOnly?: boolean | null }>).filter((r) => r.doctype)
    const updateOnly = new Set(active.filter((r) => r.updateOnly === true).map((r) => r.id))
    const connection = await siteCredentials(req, site.slug)
    // A site with no rule and no working connection has nothing to show; one with rules and no connection is told why.
    if (!connection.creds) return active.length === 0 ? { ok: true, url, doctypes: [] } : none(connection.error, url)
    const { creds } = connection
    try {
        // Every webhook of this CMS for the site, whichever rule it is for: they all start with the site's receiver address.
        const filters = encodeURIComponent(JSON.stringify([['request_url', 'like', `${url}/api/erpnext-rule-sync?site=${encodeURIComponent(site.slug)}%`]]))
        const found = await erp(creds, 'GET', `/api/resource/Webhook?fields=${encodeURIComponent('["name","webhook_doctype","webhook_docevent","enabled","request_url"]')}&filters=${filters}&limit_page_length=0`)
        if (found.status !== 200) return none(`ERPNext answered ${found.status} when asked for its webhooks.`, url)
        const hooks = (found.body.data as Array<{ webhook_doctype?: string; webhook_docevent?: string; enabled?: unknown; request_url?: string }> | undefined) ?? []
        const submittable = await submittableDoctypes(creds, active.map((r) => r.doctype as string))
        const lead = await leadWebhookState(creds, site.slug)
        return {
            ok: true,
            url,
            leadConversion: lead.state,
            // One row for each rule: which of ITS webhooks exist, found by the rule id in their address.
            doctypes: active.map((rule) => {
                const own = hooks.filter((h) => h.webhook_doctype === rule.doctype && (h.request_url ?? '').endsWith(`&rule=${rule.id}`))
                return {
                    doctype: rule.doctype as string,
                    rules: [rule.label ?? String(rule.id)],
                    ruleIds: [rule.id],
                    save: stateOf(own.filter((h) => h.webhook_docevent === 'on_update')),
                    remove: updateOnly.has(rule.id) ? null : stateOf(own.filter((h) => h.webhook_docevent === 'on_trash')),
                    cancel: submittable.has(rule.doctype as string) ? stateOf(own.filter((h) => h.webhook_docevent === 'on_cancel')) : null,
                    afterSubmit: submittable.has(rule.doctype as string) ? stateOf(own.filter((h) => h.webhook_docevent === 'on_update_after_submit')) : null,
                }
            }),
        }
    } catch (error) {
        return none(`ERPNext could not be asked for its webhooks (${error instanceof Error ? error.message : 'unknown error'}).`, url)
    }
}
