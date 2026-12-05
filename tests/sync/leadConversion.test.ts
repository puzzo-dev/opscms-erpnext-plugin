import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, it } from 'node:test'

import type { PayloadRequest } from 'payload'

import { contactOf, convertedLeadContact, convertedLeadName, LEAD_CONVERTED_EVENT, raiseLeadConverted } from '../../src/sync/leadConversion'

/**
 * A converted Lead, heard from ERPNext, raised for the platform with the person's email addresses and phone numbers.
 */

describe('which deliveries are a converted Lead', () => {
    it('is a Customer made from a Lead, or a Lead whose status is Converted', () => {
        assert.equal(convertedLeadName('Customer', { name: 'Ada', lead_name: ' CRM-LEAD-0001 ' }), 'CRM-LEAD-0001')
        assert.equal(convertedLeadName('Customer', { name: 'Ada', lead_name: '' }), null)
        assert.equal(convertedLeadName('Customer', { name: 'Ada' }), null)
        assert.equal(convertedLeadName('Lead', { name: 'CRM-LEAD-0001', status: 'Converted' }), 'CRM-LEAD-0001')
        assert.equal(convertedLeadName('Lead', { name: 'CRM-LEAD-0001', status: 'Open' }), null)
        assert.equal(convertedLeadName('Item', { name: 'X', lead_name: 'CRM-LEAD-0001' }), null)
    })

    it('reads each email address and phone number once', () => {
        assert.deepEqual(contactOf({ email_id: ' Ada@Example.com ', mobile_no: '+234 801', phone: '+234 801', whatsapp_no: '0802' }), {
            emails: ['ada@example.com'],
            phones: ['+234 801', '0802'],
        })
        assert.deepEqual(contactOf({}), { emails: [], phones: [] })
    })
})

describe('who the converted Lead is', () => {
    afterEach(() => {
        delete process.env.ERPNEXT_ALLOW_PRIVATE_URLS
    })

    it('for a Customer, reads the Lead it names from ERPNext and adds the Customer\'s own details', async () => {
        const asked: string[] = []
        const server = createServer((req, res) => {
            asked.push(`${req.url} ${req.headers.authorization}`)
            res.setHeader('content-type', 'application/json')
            res.end(JSON.stringify({ data: { name: 'CRM-LEAD-0001', email_id: 'lead@example.com', mobile_no: '08011112222' } }))
        })
        await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
        process.env.ERPNEXT_ALLOW_PRIVATE_URLS = 'true'
        try {
            const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
            const contact = await convertedLeadContact('Customer', { name: 'Ada Ltd', lead_name: 'CRM-LEAD-0001', email_id: 'ada@example.com' }, 'CRM-LEAD-0001', {
                url,
                apiKey: 'k',
                apiSecret: 's',
            })
            assert.deepEqual(contact, { name: 'CRM-LEAD-0001', emails: ['lead@example.com', 'ada@example.com'], phones: ['08011112222'], customer: 'Ada Ltd' })
            assert.deepEqual(asked, ['/api/resource/Lead/CRM-LEAD-0001 token k:s'])
        } finally {
            server.close()
        }
    })

    it('for a Customer whose Lead cannot be read, keeps the Customer\'s own details', async () => {
        const server = createServer((_req, res) => {
            res.statusCode = 404
            res.end('{}')
        })
        await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
        process.env.ERPNEXT_ALLOW_PRIVATE_URLS = 'true'
        try {
            const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
            const contact = await convertedLeadContact('Customer', { name: 'Ada Ltd', lead_name: 'L1', mobile_no: '0801' }, 'L1', { url, apiKey: 'k', apiSecret: 's' })
            assert.deepEqual(contact, { name: 'L1', emails: [], phones: ['0801'], customer: 'Ada Ltd' })
        } finally {
            server.close()
        }
        const noConnection = await convertedLeadContact('Customer', { name: 'Ada Ltd', email_id: 'ada@example.com' }, 'L1', null)
        assert.deepEqual(noConnection.emails, ['ada@example.com'])
    })

    it('for a Lead, is the Lead delivered, without asking ERPNext', async () => {
        const contact = await convertedLeadContact('Lead', { name: 'L1', email_id: 'a@b.co', whatsapp_no: '0803' }, 'L1', null)
        assert.deepEqual(contact, { name: 'L1', emails: ['a@b.co'], phones: ['0803'] })
    })
})

describe('raising the event', () => {
    const warnings: string[] = []
    const req = { payload: { logger: { warn: (message: string) => warnings.push(message) } } } as unknown as PayloadRequest

    it('raises it for the site with the contact, under the host\'s name for it', async () => {
        const raised: unknown[] = []
        const emit = async (...args: unknown[]) => raised.push(args.slice(1, 3))
        const contact = { name: 'L1', emails: ['a@b.co'], phones: [] }
        assert.equal(await raiseLeadConverted(req, emit, 'host.lead.converted', 'avril', contact), true)
        assert.equal(await raiseLeadConverted(req, emit, undefined, 'avril', contact), true)
        assert.deepEqual(raised, [
            ['host.lead.converted', { siteSlug: 'avril', data: { lead: contact } }],
            [LEAD_CONVERTED_EVENT, { siteSlug: 'avril', data: { lead: contact } }],
        ])
    })

    it('raises nothing without an emitter or anything to find the person by, and survives an emitter that fails', async () => {
        const emit = async () => {
            throw new Error('queue down')
        }
        assert.equal(await raiseLeadConverted(req, undefined, undefined, 'avril', { name: 'L1', emails: ['a@b.co'], phones: [] }), false)
        assert.equal(await raiseLeadConverted(req, async () => undefined, undefined, 'avril', { name: 'L1', emails: [], phones: [] }), false)
        assert.equal(await raiseLeadConverted(req, emit, undefined, 'avril', { name: 'L1', emails: ['a@b.co'], phones: [] }), false)
        assert.match(warnings.at(-1) ?? '', /queue down/)
    })
})
