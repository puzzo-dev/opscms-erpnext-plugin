import { APIError, ValidationError } from 'payload'
import { EventEmitter } from 'node:events'

import { registerPlatform } from 'opscms-sdk'
import type { ErrorService, PlatformServices, StorefrontServices } from 'opscms-sdk'
import type { PayloadRequest } from 'payload'

/**
 * A stand-in for the platform, for the plugin's tests: the services the plugin asks for, with the behaviour it relies on and nothing else.
 *
 *  - a request is internal when it carries the secret in INTERNAL_API_SECRET;
 *  - an address is safe when it is not private (a test that talks to a server of its own turns that on with ERPNEXT_ALLOW_PRIVATE_URLS);
 *  - a secret is kept as `enc:` and the text; the rate limit is a fixed window in memory;
 *  - the platform's events are kept in `raised`.
 */

export const systemEvents = new EventEmitter()
export const raised: Array<{ event: string; data: unknown }> = []
/** What the plugin asked the platform to refuse as an address, so a test can see the question. */
export const addressesAsked: string[] = []

/** Collections whose plugin says a sync only updates them. A test adds one. */
export const updatesOnlyCollections = new Set<string>()

const hasSiteField = (fields: unknown): boolean => {
    if (!Array.isArray(fields)) return false
    return (fields as Array<Record<string, unknown>>).some(
        (field) => (field?.type === 'relationship' && field.name === 'site') || hasSiteField(field?.fields) || (Array.isArray(field?.tabs) && (field.tabs as Array<{ fields?: unknown }>).some((tab) => hasSiteField(tab.fields))),
    )
}

/** The leads the plugin told the platform became customers. */
export const leadsConverted: Array<{ siteSlug: string; lead: unknown }> = []
/** The claims held now (in memory). */
const held = new Set<string>()
const windows = new Map<string, { count: number; resetAt: number }>()
export const resetFakePlatform = (): void => {
    windows.clear()
    held.clear()
    leadsConverted.length = 0
    raised.length = 0
    addressesAsked.length = 0
    systemEvents.removeAllListeners()
    updatesOnlyCollections.clear()
}

const limit = (key: string, max: number, windowMs: number): { allowed: true } | { allowed: false; retryAfterMs: number } => {
    const now = Date.now()
    const current = windows.get(key)
    if (!current || current.resetAt <= now) {
        windows.set(key, { count: 1, resetAt: now + windowMs })
        return { allowed: true }
    }
    current.count += 1
    return current.count > max ? { allowed: false, retryAfterMs: current.resetAt - now } : { allowed: true }
}

const isInternal = (req: PayloadRequest): boolean => {
    const provided = req.headers?.get('x-internal-auth') ?? null
    return provided !== null && provided === process.env.INTERNAL_API_SECRET
}

const PRIVATE = /^(localhost|127\.|10\.|192\.168\.|169\.254\.|\[?::1\]?$|0\.0\.0\.0)/

type All = PlatformServices & StorefrontServices & { errors: ErrorService }

const services = {
    access: {
        siteScopedRead: () => async () => true,
        siteScopedCreate: async () => true,
        siteScopedUpdate: () => async () => true,
        siteScopedDelete: () => async () => true,
        adminsOnly: (inner) => inner,
        contentRead: () => async () => true,
        superAdminOnly: () => true,
        userSiteId: (user) => (user.site as string | number | null) ?? null,
        userOrgId: (user) => (user.organization as string | number | null) ?? null,
        internalScopedSiteId: async () => null,
        internalScope: (req) => (isInternal(req) ? '*' : null),
    },
    secrets: { encrypt: async (_payload, _site, plaintext) => `enc:${plaintext}`, decrypt: (stored) => stored.replace(/^enc:/, '') },
    network: {
        assertSafePublicUrl: async (url) => {
            addressesAsked.push(String(url))
            const host = new URL(String(url)).hostname
            if (PRIVATE.test(host)) throw new Error(`${host} is not a public address`)
        },
        pinnedFetch: () => fetch,
    },
    internal: { isInternal, resolveSite: async (_req, bodySite) => (bodySite as string | number | null | undefined) ?? null },
    notifications: { notify: async () => ({ success: true, results: [] }), renderTemplate: (template, variables) => String(template).replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_all, name: string) => String(name.split('.').reduce<unknown>((value, part) => (value as Record<string, unknown> | undefined)?.[part], variables) ?? '')) },
    tenancy: {
        pinSite: async (_req, submitted, original) => original ?? submitted,
        pinOrganization: async (_req, submitted) => submitted,
        authorizeSite: async (_req, requested) => ({ ok: true, siteId: requested == null ? null : String(requested) }),
        userMayAccessSite: async () => true,
    },
    // The platform's own policy is tested in the platform. This one holds what the plugin's tests need: a collection must exist, belong to a site, and hold no accounts.
    sync: {
        targetProblem: (payload, collection) => {
            const slug = String(collection)
            const config = (payload.collections as unknown as Record<string, { config?: { auth?: unknown; fields?: unknown } }>)[slug]?.config
            if (!config) return `"${slug}" is not a collection`
            if (slug.startsWith('payload-')) return `"${slug}" is one of Payload's own collections`
            if (config.auth) return `"${slug}" holds sign-in accounts`
            return hasSiteField(config.fields) ? null : `"${slug}" does not belong to a site`
        },
        mappingProblem: (payload, collection, mappings) => {
            const fields = ((payload.collections as unknown as Record<string, { config?: { fields?: Array<{ name?: string; access?: { update?: unknown } }> } }>)[String(collection).trim()]?.config?.fields ?? [])
            // A field with a write rule of its own is one only the platform writes (an order's payment state, say).
            const locked = new Set(fields.filter((field) => field.name && field.access?.update).map((field) => field.name as string))
            for (const row of (Array.isArray(mappings) ? mappings : []) as Array<{ payload_field?: unknown }>) {
                const name = String(row?.payload_field ?? '').split('.')[0].trim()
                if (['id', 'site', 'organization', 'createdAt', 'updatedAt'].includes(name)) return `"${name}" says whose a document is, so a sync cannot set it.`
                if (locked.has(name)) return `"${name}" is written only by the platform itself, so a sync cannot set it.`
            }
            return null
        },
        updatesOnly: (_payload, collection) => updatesOnlyCollections.has(collection),
    },
    // What the plugin told the platform about leads that became customers.
    conversions: { leadConverted: async (_payload, siteSlug, lead) => void leadsConverted.push({ siteSlug, lead }) },
    // In memory, one process: a claim is held until it is given back, and a row lock runs the function at once with a request of its own.
    locks: {
        claim: async (_payload, key) => (held.has(key) ? false : (held.add(key), true)),
        release: async (_payload, key) => void held.delete(key),
        withLock: async (_payload, _key, fn) => fn(),
        withRowLock: async (_payload, _table, _id, fn) => fn({ payload: _payload } as unknown as PayloadRequest),
    },
    collections: { wrap: (collections) => collections, hidden: () => false },
    errors: {
        validation: (errors: Array<{ path: string; message: string }>) => new ValidationError({ errors }),
        api: (message: string, status?: number, data?: Record<string, unknown>, isPublic?: boolean) => new APIError(message, status, data, isPublic),
    },
    rateLimit: { check: async (key, max, windowMs) => limit(key, max, windowMs), clientIp: (req) => req.headers?.get('x-forwarded-for') ?? 'unidentified', visitorKey: undefined },
    automation: {
        emitSystemEvent: async (_payload, event, data) => {
            raised.push({ event, data })
            systemEvents.emit(event, data)
            return { enqueued: 0, failed: 0 }
        },
        ensureEventHandler: async () => {},
        registerStep: () => {},
        registerAction: () => {},
        triggerCollectionWorkflows: async () => 0,
    },
    database: { execute: async () => {} },
} satisfies { [K in keyof All]?: Partial<All[K]> }

/** Put the stand-in where the SDK looks. Call it once at the top of a test file (tests/support/installAtLoad.ts does). */
export const installFakePlatform = (): void => {
    registerPlatform(services as unknown as PlatformServices)
}
