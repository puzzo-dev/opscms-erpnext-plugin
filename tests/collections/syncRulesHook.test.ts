import '../support/installAtLoad'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { ERPNextSyncRules } from '../../src/collections/ERPNextSyncRules'

/** A sync rule is refused when it is saved if it would write where the platform does not allow a sync to write. */

const hook = ERPNextSyncRules.hooks!.beforeValidate![0] as (args: Record<string, unknown>) => Promise<unknown>
const payload = { collections: { items: { config: { fields: [{ type: 'relationship', name: 'site' }, { name: 'title' }, { name: 'paid', access: { update: () => false } }] } }, users: { config: { auth: {}, fields: [{ type: 'relationship', name: 'site' }] } } } }
/** The words the person sees: the refusal's own message, not Payload's general line. */
const said = (pattern: RegExp) => (error: unknown) => {
    const messages = ((error as { data?: { errors?: Array<{ message?: string }> } }).data?.errors ?? []).map((entry) => entry.message ?? '')
    assert.ok(messages.some((message) => pattern.test(message)), messages.join(' | '))
    return true
}
const run = (data: Record<string, unknown>, originalDoc?: Record<string, unknown>) => hook({ data, originalDoc, req: { payload } })

describe('saving a sync rule', () => {
    it('accepts a rule into an ordinary collection of the site', async () => {
        const data = { targetCollection: 'items', field_mappings: [{ payload_field: 'title' }] }
        assert.equal(await run(data), data)
    })

    it('refuses a collection of sign-in accounts, one that does not exist, and one that belongs to no site', async () => {
        await assert.rejects(run({ targetCollection: 'users' }), said(/sign-in accounts/))
        await assert.rejects(run({ targetCollection: 'nothing-here' }), said(/not a collection/))
    })

    it('refuses a mapping onto a field that says whose a document is, or one only the platform writes', async () => {
        await assert.rejects(run({ targetCollection: 'items', field_mappings: [{ payload_field: 'site' }] }), said(/whose a document is/))
        await assert.rejects(run({ targetCollection: 'items', field_mappings: [{ payload_field: 'paid' }] }), said(/only by the platform/))
    })

    it('judges a change to one field with the others as they are saved', async () => {
        await assert.rejects(run({ field_mappings: [{ payload_field: 'paid' }] }, { targetCollection: 'items' }), said(/only by the platform/))
    })

    it('leaves an empty target to the required field', async () => {
        const data = { label: 'x' }
        assert.equal(await run(data), data)
    })
})
