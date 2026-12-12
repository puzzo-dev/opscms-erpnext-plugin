import './support/installAtLoad'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { DOCTYPES_PAGE_SIZE, erpCompanyOptions, erpCustomerGroupOptions, erpDocTypeFieldOptions, erpDocTypeOptions } from '../src/options'
import { API_KEY_CONFIG, answers, calls, json, payloadWith, useStubbedErpnext } from './support/erpStub'

useStubbedErpnext()

const contextOf = (payload: never, extra: Record<string, unknown> = {}) => ({ req: { payload }, user: { id: 1, role: 'admin' }, siteId: 7, ...extra }) as never

describe('the lists of the dropdowns', () => {
    it('lists the DocTypes of the site\'s own ERPNext, without single types and child tables, grouped by module', async () => {
        answers.set('/api/resource/DocType?', () =>
            json({ data: [{ name: 'Customer', module: 'Selling' }, { name: 'Selling Settings', module: 'Selling', issingle: 1 }, { name: 'Sales Order Item', module: 'Selling', istable: 1 }, { name: 'Lead', module: 'CRM' }] }),
        )
        const { payload } = payloadWith(API_KEY_CONFIG)
        const result = await erpDocTypeOptions(contextOf(payload), {})
        assert.deepEqual(result.options, [{ value: 'Customer', label: 'Customer', group: 'Selling' }, { value: 'Lead', label: 'Lead', group: 'CRM' }])
        assert.equal(result.nextPage, undefined)
        assert.match(calls[0]!.url, /^http:\/\/localhost:8000\/api\/resource\/DocType\?/)
    })

    it('says there is another page when ERPNext sent a full one, and asks for the page it is given, searched by name', async () => {
        const full = Array.from({ length: DOCTYPES_PAGE_SIZE }, (_, i) => ({ name: `Doc ${i}` }))
        answers.set('/api/resource/DocType?', () => json({ data: full }))
        const { payload } = payloadWith(API_KEY_CONFIG)
        const result = await erpDocTypeOptions(contextOf(payload), { page: 2, search: 'Doc' })
        assert.equal(result.nextPage, 3)
        assert.match(calls[0]!.url, /limit_start=1000/)
        assert.match(decodeURIComponent(calls[0]!.url), /\["name","like","%Doc%"\]/)
    })

    it('answers with no options, and asks ERPNext nothing, when no site is chosen yet', async () => {
        const { payload } = payloadWith(API_KEY_CONFIG)
        assert.deepEqual(await erpDocTypeOptions(contextOf(payload, { siteId: undefined }), {}), { options: [] })
        assert.equal(calls.length, 0)
    })

    it('tells the person, in a sentence, when the site has no connection', async () => {
        const { payload } = payloadWith(null)
        await assert.rejects(erpDocTypeOptions(contextOf(payload), {}), /no active ERPNext connection/)
    })

    it('tells the person when ERPNext refuses the keys, and when it cannot be reached', async () => {
        const { payload } = payloadWith(API_KEY_CONFIG)
        answers.set('/api/resource/DocType?', () => json({}, 403))
        await assert.rejects(erpDocTypeOptions(contextOf(payload), {}), /refused the keys/)
        answers.set('/api/resource/DocType?', () => {
            throw new Error('connect ECONNREFUSED')
        })
        await assert.rejects(erpDocTypeOptions(contextOf(payload), {}), /could not be reached/)
    })

    it('lists the fields of a DocType as "Label (fieldname)" in order of the label, leaving out the layout fields', async () => {
        answers.set('/api/resource/DocType/Customer', () =>
            json({ data: { fields: [{ fieldname: 'customer_name', label: 'Full Name', fieldtype: 'Data' }, { fieldname: 'sb1', fieldtype: 'Section Break' }, { fieldname: 'email_id', fieldtype: 'Data' }] } }),
        )
        const { payload } = payloadWith(API_KEY_CONFIG)
        const result = await erpDocTypeFieldOptions(contextOf(payload), { doctype: 'Customer' })
        assert.deepEqual(result.options, [{ value: 'email_id', label: 'email_id (email_id)' }, { value: 'customer_name', label: 'Full Name (customer_name)' }])
        assert.deepEqual(await erpDocTypeFieldOptions(contextOf(payload), {}), { options: [] }, 'no DocType chosen yet')
    })

    it('lists the customer groups in order', async () => {
        answers.set('Customer Group', () => json({ data: [{ name: 'Retail' }, { name: 'Commercial' }] }))
        const { payload } = payloadWith(API_KEY_CONFIG)
        assert.deepEqual((await erpCustomerGroupOptions(contextOf(payload), {})).options.map((o) => o.value), ['Commercial', 'Retail'])
    })

    it('lists the companies the connection saved, from the stored list or from text, and none for a new connection', async () => {
        const companies = [{ name: 'Avril', company_name: 'Avril Beetails', country: 'Nigeria' }, { name: 'Other' }]
        const { payload: stored } = payloadWith({ ...API_KEY_CONFIG, availableCompanies: companies })
        const context = (payload: never, id?: number) => ({ ...(contextOf(payload) as object), document: id === undefined ? undefined : { id } }) as never
        assert.deepEqual((await erpCompanyOptions(context(stored, 3), {})).options, [{ value: 'Avril', label: 'Avril Beetails (Nigeria)' }, { value: 'Other', label: 'Other' }])
        const { payload: text } = payloadWith({ ...API_KEY_CONFIG, availableCompanies: JSON.stringify(companies) })
        assert.equal((await erpCompanyOptions(context(text, 3), {})).options.length, 2)
        assert.deepEqual(await erpCompanyOptions(context(stored), {}), { options: [] })
    })
})
