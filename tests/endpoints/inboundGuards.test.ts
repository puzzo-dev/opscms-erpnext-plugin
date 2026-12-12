import '../support/installAtLoad'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { describe, it } from 'node:test'

import type { PayloadRequest } from 'payload'

import { createSyncFromERPNextEndpoint } from '../../src/endpoints/syncFromERPNext'

/** What the inbound endpoint refuses before it applies anything: a body that declares too much, a flood, and a site that holds a rule aimed where no rule may write. */

const SECRET = 'site-secret'

function delivery(options: { rules?: Array<Record<string, unknown>>; collections?: Record<string, unknown>; headers?: Record<string, string>; address?: string } = {}) {
    const raw = JSON.stringify({ event: 'on_update', doctype: 'Item', data: { name: 'ITM-1' } })
    const headers = new Headers({ 'x-frappe-webhook-signature': createHmac('sha256', SECRET).update(raw).digest('base64'), 'x-forwarded-for': options.address ?? '203.0.113.9', ...options.headers })
    const payload = {
        collections: options.collections ?? {},
        find: async ({ collection }: { collection: string }) => {
            if (collection === 'sites') return { docs: [{ id: 7 }], totalDocs: 1 }
            if (collection === 'erpnext-config') return { docs: [{ id: 1, webhookSecret: SECRET }], totalDocs: 1 }
            if (collection === 'erpnext-sync-rules') return { docs: options.rules ?? [], totalDocs: (options.rules ?? []).length }
            throw new Error(`unexpected ${collection}`)
        },
        logger: { info: () => {}, warn: () => {}, error: () => {} },
    }
    return { url: 'https://cms.example/api/erpnext-sync?site=guards', headers, body: raw, payload } as unknown as PayloadRequest
}

const endpoint = createSyncFromERPNextEndpoint()

describe('the inbound sync, before it applies anything', () => {
    it('refuses a body that declares more than a delivery can weigh, without reading it', async () => {
        const res = await endpoint.handler(delivery({ headers: { 'content-length': String(5 * 1024 * 1024) } }))
        assert.equal(res.status, 413)
    })

    it('stops an address that makes more than 120 deliveries a minute for one site', async () => {
        const statuses: number[] = []
        for (let i = 0; i < 125; i += 1) statuses.push((await endpoint.handler(delivery({ address: '198.51.100.77' }))).status)
        assert.ok(statuses.slice(0, 120).every((status) => status !== 429), 'the first 120 are let through')
        assert.equal(statuses[124], 429)
        // Another address is not held up by it.
        assert.notEqual((await endpoint.handler(delivery({ address: '198.51.100.78' }))).status, 429)
    })

    it('writes nothing for a site that holds a rule aimed at a collection no rule may write into', async () => {
        const res = await endpoint.handler(delivery({ address: '192.0.2.1', rules: [{ id: 4, targetCollection: 'users', field_mappings: [] }] }))
        assert.equal(res.status, 403)
        assert.match(String((await res.json()).error), /not allowed/)
    })

    it('lets a site whose rules write into an ordinary collection of the site go on to the rule that matches', async () => {
        const collections = { items: { config: { fields: [{ type: 'relationship', name: 'site' }, { name: 'title' }] } } }
        const rule = { id: 4, doctype: 'Item', isActive: true, targetCollection: 'items', field_mappings: [{ erp_field: 'name', payload_field: 'title' }] }
        const res = await endpoint.handler(delivery({ address: '192.0.2.2', collections, rules: [rule] }))
        assert.notEqual(res.status, 403)
    })
})
