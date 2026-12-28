import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { backfillQuery } from '../src/sync/runSyncRule'

const rule = (filters: unknown) => ({ doctype: 'Item Price', filters, field_mappings: [{ erp_field: 'item_code', payload_field: 'erp_item_code' }, { erp_field: 'price_list_rate', payload_field: 'price' }] }) as never

describe('what the backfill asks ERPNext for', () => {
    it('sends a filter that came back from the database as objects with position keys as the lists ERPNext takes (this was a 500, KeyError: 0)', () => {
        const stored = [{ '0': 'selling', '1': '=', '2': 1 }, { '0': 'price_list', '1': '=', '2': 'Standard Selling' }]
        const qs = backfillQuery(rule(stored))
        assert.deepEqual(JSON.parse(qs.get('filters') as string), [['selling', '=', 1], ['price_list', '=', 'Standard Selling']])
        assert.deepEqual(JSON.parse(qs.get('fields') as string), ['item_code', 'price_list_rate'])
        assert.equal(qs.get('limit_page_length'), '0')
    })

    it('leaves a list of lists, the same list as text, and a plain object as they mean', () => {
        assert.deepEqual(JSON.parse(backfillQuery(rule([['has_variants', '=', 0]])).get('filters') as string), [['has_variants', '=', 0]])
        assert.deepEqual(JSON.parse(backfillQuery(rule('[["disabled","=",0]]')).get('filters') as string), [['disabled', '=', 0]])
        assert.deepEqual(JSON.parse(backfillQuery(rule({ disabled: 0 })).get('filters') as string), [['disabled', '=', 0]])
    })

    it('sends no filter for a rule with none', () => {
        for (const none of [undefined, null, '', [], {}]) assert.equal(backfillQuery(rule(none)).has('filters'), false)
    })
})
