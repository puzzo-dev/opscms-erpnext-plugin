import assert from 'node:assert/strict'
import { test } from 'node:test'

import { customWithEvents, EVENTS } from '../src/events'

test('every event the plugin raises is declared, replacing an entry the platform already had', () => {
    const listed = [{ name: 'email.bounce', raisedBy: 'platform' }, { name: EVENTS.LEAD_CONVERTED, raisedBy: 'erpnext-sync', label: 'old' }]
    const events = customWithEvents({ kept: true, workflowEvents: listed }).workflowEvents as Array<{ name: string; label?: string }>
    assert.deepEqual(events.map((event) => event.name), ['email.bounce', ...Object.values(EVENTS)])
    assert.notEqual(events.find((event) => event.name === EVENTS.LEAD_CONVERTED)!.label, 'old')
})
