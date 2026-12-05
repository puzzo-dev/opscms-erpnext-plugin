import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { describe, it } from 'node:test'

import type { PayloadRequest } from 'payload'

import { createSyncFromERPNextEndpoint } from '../../src/endpoints/syncFromERPNext'

/**
 * The inbound sync hears a converted Lead without a sync rule, from a webhook signed the way ERPNext 15 signs (X-Frappe-Webhook-Signature, base64).
 */

const SECRET = 'site-secret'

function delivery(body: object, sign: 'frappe' | 'hex' | 'wrong') {
    const raw = JSON.stringify(body)
    const mac = createHmac('sha256', sign === 'wrong' ? 'other' : SECRET).update(raw)
    const headers = new Headers(sign === 'hex' ? { 'x-erpnext-signature': mac.digest('hex') } : { 'x-frappe-webhook-signature': mac.digest('base64') })
    const payload = {
        find: async ({ collection }: { collection: string }) => {
            if (collection === 'sites') return { docs: [{ id: 7 }], totalDocs: 1 }
            if (collection === 'erpnext-config') return { docs: [{ id: 1, webhookSecret: SECRET }], totalDocs: 1 }
            if (collection === 'erpnext-sync-rules') return { docs: [], totalDocs: 0 }
            throw new Error(`unexpected ${collection}`)
        },
        logger: { info: () => {}, warn: () => {}, error: () => {} },
    }
    return { url: 'https://cms.example/api/erpnext-sync?site=avril', headers, body: raw, payload } as unknown as PayloadRequest
}

const customer = { event: 'after_insert', doctype: 'Customer', data: { name: 'Ada Ltd', lead_name: 'CRM-LEAD-0001', email_id: 'ada@example.com', mobile_no: '08012345678' } }

describe('a converted Lead at the inbound sync', () => {
    it('is raised for the site from a Customer made from a Lead, with no sync rule, signed as ERPNext signs', async () => {
        const raised: unknown[] = []
        const endpoint = createSyncFromERPNextEndpoint({ emitSystemEvent: async (_p, name, data) => raised.push([name, data]), systemEvents: { ERPNEXT_LEAD_CONVERTED: 'erpnext.lead.converted' } })
        const res = await endpoint.handler(delivery(customer, 'frappe'))
        assert.equal(res.status, 200)
        assert.equal((await res.json()).leadConverted, true)
        assert.deepEqual(raised, [
            ['erpnext.lead.converted', { siteSlug: 'avril', data: { lead: { name: 'CRM-LEAD-0001', emails: ['ada@example.com'], phones: ['08012345678'], customer: 'Ada Ltd' } } }],
        ])
    })

    it('takes the hex signature too, and refuses a wrong one', async () => {
        const endpoint = createSyncFromERPNextEndpoint({ emitSystemEvent: async () => undefined })
        assert.equal((await endpoint.handler(delivery(customer, 'hex'))).status, 200)
        assert.equal((await endpoint.handler(delivery(customer, 'wrong'))).status, 401)
    })

    it('still refuses a DocType with no rule that is not a converted Lead, and raises nothing without a host', async () => {
        const endpoint = createSyncFromERPNextEndpoint({ emitSystemEvent: async () => undefined })
        const plain = { ...customer, data: { name: 'Bo Ltd', email_id: 'bo@example.com' } }
        assert.equal((await endpoint.handler(delivery(plain, 'frappe'))).status, 400)
        assert.equal((await createSyncFromERPNextEndpoint().handler(delivery(customer, 'frappe'))).status, 400)
    })
})
