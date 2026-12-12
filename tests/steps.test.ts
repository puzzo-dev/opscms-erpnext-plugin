import './support/installAtLoad'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { fieldMappingToRecord, runTriggerErp, triggerErpStep } from '../src/steps/triggerErp'
import { API_KEY_CONFIG, answers, calls, json, payloadWith, useStubbedErpnext } from './support/erpStub'

useStubbedErpnext()

const run = (step: Record<string, unknown>, workflowContext: Record<string, unknown> = {}) => {
    const { payload } = payloadWith(API_KEY_CONFIG)
    return runTriggerErp({ payload, workflowContext: { siteSlug: 'avril', ...workflowContext }, step })
}

describe('the workflow step "Trigger ERP Action"', () => {
    it('keeps the block name and the fields workflows were saved with', () => {
        assert.equal(triggerErpStep.blockType, 'trigger_erp')
        assert.deepEqual((triggerErpStep.fields as Array<{ name: string }>).map((field) => field.name), ['doctype', 'action', 'result_key', 'field_mapping', 'unique_by'])
    })

    it('draws its pickers from the plugin\'s own lists', () => {
        const widgets = JSON.stringify(triggerErpStep.fields)
        assert.match(widgets, /"action":"erp-doctypes"/)
        assert.match(widgets, /"action":"erp-doctype-fields"/)
        assert.match(widgets, /"widget":"workflow-variable"/)
    })

    it('turns the list of mapped pairs into the record the calls read', () => {
        assert.deepEqual(fieldMappingToRecord([{ target_field: 'customer_name', source_field: '{{doc.name}}' }, { target_field: 'x' }]), { customer_name: '{{doc.name}}' })
        assert.equal(fieldMappingToRecord(undefined), null)
        assert.deepEqual(fieldMappingToRecord({ a: 'b' }), { a: 'b' })
    })

    it('creates a document for POST, reading its values from what the workflow knows', async () => {
        answers.set('/api/resource/Lead', () => json({ data: { name: 'CRM-LEAD-1' } }))
        const result = await run(
            { doctype: 'Lead', action: 'POST', result_key: 'lead', field_mapping: [{ target_field: 'lead_name', source_field: '{{name}}' }] },
            { name: 'Ada' },
        )
        assert.equal(result.success, true, result.error)
        assert.equal(result.data?.lead_name, 'CRM-LEAD-1')
        const post = calls.find((call) => call.method === 'POST')!
        assert.equal((post.body as Record<string, unknown>).lead_name, 'Ada')
    })

    it('reads documents for GET and keeps what it found under the result key', async () => {
        answers.set('/api/resource/Customer', () => json({ data: [{ name: 'C-1' }] }))
        const result = await run({ doctype: 'Customer', action: 'GET', result_key: 'found', field_mapping: [{ target_field: 'filters', source_field: '[["email_id","=","a@b.c"]]' }] })
        assert.equal(result.success, true, result.error)
        assert.equal(result.data?.found_name, 'C-1')
        assert.equal(calls[0]!.method, 'GET')
    })

    it('stops with a reason when the site has no connection', async () => {
        const { payload } = payloadWith(null)
        const result = await runTriggerErp({ payload, workflowContext: { siteSlug: 'avril' }, step: { doctype: 'Lead', action: 'POST', field_mapping: [] } })
        assert.equal(result.success, false)
        assert.match(result.error ?? '', /Missing ERP credentials for site: avril/)
    })

    it('adds a note, not an update, when the mapping has an add_note row (and escapes the visitor\'s words)', async () => {
        answers.set('/api/resource/Lead/CRM-LEAD-1', (call) => (call.method === 'GET' ? json({ data: { notes: [] } }) : json({ data: {} })))
        answers.set('get_logged_user', () => json({ message: 'api@erp' }))
        answers.set('get_single_value', () => json({ message: 'UTC' }))
        const result = await run(
            {
                doctype: 'Lead',
                action: 'PUT',
                field_mapping: [{ target_field: 'doc_name', source_field: 'CRM-LEAD-1' }, { target_field: 'add_note', source_field: '{{message}}' }],
            },
            { message: '<b>hi</b>' },
        )
        assert.equal(result.success, true, result.error)
        const put = calls.find((call) => call.method === 'PUT')!
        const notes = (put.body as { notes: Array<{ note: string; added_by?: string }> }).notes
        assert.equal(notes[0]!.note, '<p>&lt;b&gt;hi&lt;/b&gt;</p>')
        assert.equal(notes[0]!.added_by, 'api@erp')
    })
})
