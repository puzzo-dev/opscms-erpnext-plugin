import type { CollectionSlug, Field } from 'payload'

import { hostErrors, platform } from 'opscms-sdk'
import type { OptionsFn } from 'opscms-sdk'

import { authHeaders, getCredentials } from './endpoints/erpnextProxy'
import { syncTargetProblem } from './sync/target'
import { erpFetch, validateErpUrl } from './utils/network'

/**
 * The lists the admin's dropdowns show: the DocTypes, fields and customer groups of the site's own ERPNext, the companies the connection saved, and the collections
 * and fields of the platform a rule can write to. The platform draws each as a select and asks these functions for the options. It has already checked the person's role
 * and their access to the site, so a function here only answers. The ERPNext in use is the one on the site's connection, never one the caller names.
 */

const refuse = (message: string, status = 409) => hostErrors().api(message, status, undefined, true)

/** A page of DocTypes asked of ERPNext at once. A later page is asked for when the person scrolls to the end of the list. */
export const DOCTYPES_PAGE_SIZE = 500

interface Connection {
    url: string
    headers: Record<string, string>
}

/** The ERPNext connection of the site the field is on, ready to call. Throws, in words a person can act on, when there is none. */
async function connectionOf(context: Parameters<OptionsFn>[0]): Promise<Connection> {
    const { req, siteId } = context
    if (siteId === undefined) throw refuse('Choose the site first.')
    const site = (await req.payload.findByID({ collection: 'sites', id: siteId, depth: 0, overrideAccess: true, req }).catch(() => null)) as { slug?: string } | null
    if (!site?.slug) throw refuse('The site was not found.', 404)
    // getCredentials() branches between an API key and OAuth, and renews an OAuth token that has ended.
    const credentials = await getCredentials(req.payload, site.slug, req)
    if (!credentials) throw refuse('This site has no active ERPNext connection, or its keys are missing.')
    const url = await validateErpUrl(credentials.url)
    if (!url) throw refuse('The ERPNext address failed the security check.')
    return { url, headers: authHeaders(credentials) }
}

/** Ask ERPNext for a list. A refusal becomes a sentence for the person. */
async function ask(connection: Connection, path: string): Promise<{ data?: unknown }> {
    let response: Response
    try {
        response = await erpFetch(`${connection.url}${path}`, { method: 'GET', headers: connection.headers, signal: AbortSignal.timeout(15_000) })
    } catch {
        throw refuse('ERPNext could not be reached.', 502)
    }
    if (!response.ok) {
        const unauthorised = response.status === 401 || response.status === 403
        throw refuse(unauthorised ? 'ERPNext refused the keys. Check the API key and secret on the connection.' : `ERPNext answered HTTP ${response.status}.`, 502)
    }
    return (await response.json()) as { data?: unknown }
}

/** The DocTypes a rule or a workflow step can use (not single DocTypes, not child tables), a page at a time, searched by name. */
export const erpDocTypeOptions: OptionsFn = async (context, input) => {
    if (context.siteId === undefined) return { options: [] }
    const connection = await connectionOf(context)
    const page = Math.max(0, Math.floor(Number(input.page) || 0))
    const search = typeof input.search === 'string' ? input.search.trim() : ''
    // An explicit, stable order: without one, ERPNext does not promise the same order twice, and a later page could repeat or skip a record.
    const filters = search ? `&filters=${encodeURIComponent(JSON.stringify([['name', 'like', `%${search}%`]]))}` : ''
    const result = await ask(
        connection,
        `/api/resource/DocType?fields=["name","module","istable","issingle"]&order_by=${encodeURIComponent('name asc')}&limit_page_length=${DOCTYPES_PAGE_SIZE}&limit_start=${page * DOCTYPES_PAGE_SIZE}${filters}`,
    )
    const records = (Array.isArray(result.data) ? result.data : []) as Array<{ name: string; module?: string; istable?: 0 | 1; issingle?: 0 | 1 }>
    const options = records
        .filter((record) => record.issingle !== 1 && record.istable !== 1)
        .map((record) => ({ value: record.name, label: record.name, ...(record.module ? { group: record.module } : {}) }))
    // A full page of records, counted before the two filters (which can make a full page look short), means there is probably another page.
    return { options, ...(records.length === DOCTYPES_PAGE_SIZE ? { nextPage: page + 1 } : {}) }
}

/** The fields of a DocType, as "Label (fieldname)". */
export const erpDocTypeFieldOptions: OptionsFn = async (context, input) => {
    const doctype = typeof input.doctype === 'string' ? input.doctype.trim() : ''
    if (context.siteId === undefined || !doctype) return { options: [] }
    const connection = await connectionOf(context)
    // The DocType document itself is read, not DocField: DocField is a child table, and ERPNext's REST API refuses a list of one to most API users.
    const result = await ask(connection, `/api/resource/DocType/${encodeURIComponent(doctype)}`)
    const fields = ((result.data as { fields?: Array<{ fieldname: string; label?: string; fieldtype?: string }> } | undefined)?.fields ?? [])
        .filter((field) => field.fieldname && field.fieldtype !== 'Section Break' && field.fieldtype !== 'Column Break')
        .map((field) => ({ value: field.fieldname, label: `${field.label || field.fieldname} (${field.fieldname})` }))
    return { options: fields.sort((a, b) => a.label.localeCompare(b.label)) }
}

/** The customer groups of ERPNext. */
export const erpCustomerGroupOptions: OptionsFn = async (context) => {
    if (context.siteId === undefined) return { options: [] }
    const connection = await connectionOf(context)
    const result = await ask(connection, '/api/resource/Customer Group?fields=["name","is_group"]&limit_page_length=500')
    const groups = (Array.isArray(result.data) ? result.data : []) as Array<{ name: string }>
    return { options: groups.map((group) => ({ value: group.name, label: group.name })).sort((a, b) => a.label.localeCompare(b.label)) }
}

/** The companies the connection saved the last time it asked ERPNext for them. */
export const erpCompanyOptions: OptionsFn = async (context) => {
    const id = context.document?.id
    if (id === undefined) return { options: [] }
    const config = (await context.req.payload
        .findByID({ collection: 'erpnext-config' as unknown as CollectionSlug, id, depth: 0, overrideAccess: false, user: context.user, req: context.req })
        .catch(() => null)) as { availableCompanies?: unknown } | null
    const stored = config?.availableCompanies
    let companies: Array<{ name: string; company_name?: string; country?: string }> = []
    if (Array.isArray(stored)) companies = stored
    else if (typeof stored === 'string') {
        try { companies = JSON.parse(stored) } catch { /* a value that is not a list shows no companies */ }
    }
    return { options: companies.map((company) => ({ value: company.name, label: `${company.company_name ?? company.name}${company.country ? ` (${company.country})` : ''}` })) }
}

// ── The platform's own collections and fields (the pickers of a sync rule) ──

/** Payload's own collections and the plugin's own: never a place a sync can write. */
const HIDDEN_SLUGS = new Set(['payload-migrations', 'payload-preferences', 'payload-locked-documents', 'payload-jobs', 'erpnext-config', 'erpnext-sync-rules', 'erpnext-dead-letters'])

const labelOf = (collection: { slug: string; labels?: { plural?: unknown } }): string => {
    const plural = collection.labels?.plural
    return typeof plural === 'string' && plural ? plural : collection.slug
}

/** Whether a collection may be named at all by a rule: not Payload's own, not the plugin's own, and never one that holds sign-in accounts (their fields are password hashes). */
function nameable(payload: Parameters<OptionsFn>[0]['req']['payload'], slug: string): boolean {
    if (HIDDEN_SLUGS.has(slug) || slug.startsWith('payload-')) return false
    const config = (payload.collections as unknown as Record<string, { config?: { auth?: unknown } }>)[slug]?.config
    return Boolean(config) && !config?.auth
}

/**
 * The collections a rule can name. With `writable`, those a sync can write to (they belong to a site and hold no sign-in accounts: see sync/target.ts). Without it,
 * those a lookup can read. A person is shown what their own admin menu shows, so a site's editor does not learn the names of another site's collections.
 */
export const cmsCollectionOptions: OptionsFn = async (context, input) => {
    const { req, user } = context
    const collections = (req.payload.config.collections ?? [])
        .filter((collection) => nameable(req.payload, collection.slug))
        .filter((collection) => input.writable !== true || syncTargetProblem(req.payload, collection.slug) === null)
        .filter((collection) => !platform().collections.hidden(collection.slug, user as Record<string, unknown> | null))
        .map((collection) => ({ value: collection.slug, label: labelOf(collection as { slug: string; labels?: { plural?: unknown } }) }))
        .sort((a, b) => a.label.localeCompare(b.label))
    return { options: collections }
}

function collectFieldNames(fields: Field[], out: Array<{ value: string; type: string }>): void {
    for (const field of fields) {
        switch (field.type) {
            case 'row':
            case 'collapsible':
                collectFieldNames(field.fields, out)
                break
            case 'tabs':
                for (const tab of field.tabs) {
                    if ('name' in tab && tab.name) out.push({ value: tab.name, type: 'tab' })
                    else collectFieldNames(tab.fields, out)
                }
                break
            case 'ui':
                break
            default:
                // `type` is kept so a picker can filter by what a field can hold.
                if ('name' in field && field.name) out.push({ value: field.name, type: field.type })
        }
    }
}

/** What a `lookup` transform can match an ERPNext display name against. A relationship field would turn the text into an id and fail the query. */
const MATCHABLE_TYPES = new Set(['text', 'textarea', 'email', 'code', 'select', 'radio'])

/**
 * The fields of a collection that a rule can write: its top-level names, through the layout fields (rows, collapsibles, unnamed tabs) and not into groups, arrays
 * or blocks, which are paths and not simple targets. With `matchable`, only those a lookup can match against.
 */
export const cmsCollectionFieldOptions: OptionsFn = async (context, input) => {
    const slug = typeof input.collection === 'string' ? input.collection.trim() : ''
    if (!slug) return { options: [] }
    const collection = (context.req.payload.config.collections ?? []).find((entry) => entry.slug === slug)
    // A collection a rule cannot name is not described either.
    if (!collection || !nameable(context.req.payload, slug)) throw refuse(`${slug} is not a collection a rule can use.`, 404)
    const found: Array<{ value: string; type: string }> = []
    collectFieldNames(collection.fields as Field[], found)
    const seen = new Set<string>()
    const options = found
        .filter((field) => (seen.has(field.value) ? false : (seen.add(field.value), true)))
        .filter((field) => input.matchable !== true || MATCHABLE_TYPES.has(field.type))
        .map((field) => ({ value: field.value, label: field.value }))
        .sort((a, b) => a.label.localeCompare(b.label))
    return { options }
}
