import './support/installAtLoad'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { erpnextPlugin } from '../src/index'
import { EVENTS, erpnextEvents } from '../src/events'

test('every event the plugin raises is declared, with a label and a meaning', () => {
    assert.deepEqual(erpnextEvents.map((event) => event.name).sort(), Object.values(EVENTS).sort())
    for (const event of erpnextEvents) {
        assert.ok(event.label.trim() && event.meaning.trim(), event.name)
    }
})

test('the plugin hands its events to the platform, which marks them as the plugin\'s', async () => {
    const config = (await erpnextPlugin()({ collections: [{ slug: 'workflows', fields: [{ name: 'steps', type: 'blocks', blocks: [] }] }] } as never)) as { custom?: { workflowEvents?: Array<{ name: string; raisedBy: string }> } }
    const listed = config.custom?.workflowEvents ?? []
    assert.deepEqual(listed.map((event) => event.name).sort(), Object.values(EVENTS).sort())
    assert.ok(listed.every((event) => event.raisedBy === 'erpnext-sync'))
})
