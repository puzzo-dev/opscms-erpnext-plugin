/**
 * A stand-in for a site's ERPNext and for the platform's data, for the tests that call the plugin's lists, steps and screens.
 *
 * `fetch` is replaced for the length of a test file (`useStubbedErpnext`), so the plugin's calls to ERPNext (erpFetch, which the fake platform
 * makes an ordinary fetch) are answered from `answers`, and every call is kept in `calls`.
 */
import { after, before, beforeEach } from 'node:test'

export interface Call {
    url: string
    method: string
    body?: unknown
}

export const calls: Call[] = []
/** Answers by a part of the address. The first entry whose key the address contains wins. */
export const answers = new Map<string, (call: Call) => Response>()

export const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

export function useStubbedErpnext(): void {
    const realFetch = globalThis.fetch
    const realSwitch = process.env.ERPNEXT_ALLOW_PRIVATE_URLS
    before(() => {
        process.env.ERPNEXT_ALLOW_PRIVATE_URLS = 'true'
        globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
            const call: Call = { url: String(input), method: init?.method ?? 'GET', ...(typeof init?.body === 'string' ? { body: JSON.parse(init.body) } : {}) }
            calls.push(call)
            for (const [part, answer] of answers) if (call.url.includes(part)) return answer(call)
            return json({ exc: 'no answer for this address' }, 404)
        }) as typeof fetch
    })
    after(() => {
        globalThis.fetch = realFetch
        if (realSwitch === undefined) delete process.env.ERPNEXT_ALLOW_PRIVATE_URLS
        else process.env.ERPNEXT_ALLOW_PRIVATE_URLS = realSwitch
    })
    beforeEach(() => {
        calls.length = 0
        answers.clear()
    })
}

/** A payload that holds one site and one connection to ERPNext (an API key), and writes down what is saved. */
export function payloadWith(config: Record<string, unknown> | null, extra: Record<string, unknown> = {}) {
    const saved: Array<{ collection: string; id: unknown; data: Record<string, unknown> }> = []
    const payload = {
        find: async ({ collection }: { collection: string }) =>
            collection === 'erpnext-config' ? { totalDocs: config ? 1 : 0, docs: config ? [config] : [] } : { totalDocs: 1, docs: [{ id: 7, slug: 'avril' }] },
        findByID: async ({ collection }: { collection: string }) => (collection === 'sites' ? { id: 7, slug: 'avril' } : collection === 'erpnext-config' ? config : null),
        update: async (args: { collection: string; id: unknown; data: Record<string, unknown> }) => {
            saved.push(args)
            return {}
        },
        logger: { error: () => {}, warn: () => {}, info: () => {} },
        collections: {},
        config: { collections: [] },
        ...extra,
    }
    return { payload: payload as never, saved }
}

export const API_KEY_CONFIG = { id: 3, erpnextUrl: 'http://localhost:8000', apiKey: 'key', apiSecret: 'secret', erpnextCompany: 'Avril', isActive: true, site: 7 }
