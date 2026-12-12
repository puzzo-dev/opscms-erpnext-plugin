import '../support/installAtLoad'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { RETRY_WINDOW_MS, frappeDatetime, isAddNoteStep, noteHtml, withNote } from '../../src/actions/addNote'

describe('adding a note to an ERPNext document', () => {
    it('recognises an "add a note" step: a trigger-ERPNext PUT with an add_note row', () => {
        const step = { blockType: 'trigger_erp', action: 'PUT', field_mapping: [{ target_field: 'doc_name', source_field: '{{lead_name}}' }, { target_field: 'add_note', source_field: '{{doc.values.message}}' }] }
        assert.equal(isAddNoteStep(step), true)
        assert.equal(isAddNoteStep({ ...step, action: 'POST' }), false)
        assert.equal(isAddNoteStep({ ...step, blockType: 'send_notification' }), false)
        assert.equal(isAddNoteStep({ blockType: 'trigger_erp', action: 'PUT', field_mapping: [{ target_field: 'status', source_field: 'Open' }] }), false, 'an ordinary update is not a note')
    })

    it('escapes the visitor\'s words so they can never put markup into ERPNext, and keeps their line breaks', () => {
        assert.equal(noteHtml('Hello & <b>hi</b>\r\nsecond line'), '<p>Hello &amp; &lt;b&gt;hi&lt;/b&gt;<br>second line</p>')
        assert.equal(noteHtml('<script>alert(1)</script>'), '<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>')
    })

    it('makes no note of an empty message', () => {
        assert.equal(noteHtml('   \n '), '')
    })

    it('adds the note after the ones the document has (any number are kept), with who and when', () => {
        const existing = [{ name: 1, note: '<p>first</p>', added_by: 'a@x', added_on: '2026-11-01 10:00:00' }]
        const next = withNote(existing, '<p>second</p>', 'Administrator', '2026-11-17 22:00:00')!
        assert.equal(next.length, 2)
        assert.deepEqual(next[0], existing[0])
        assert.deepEqual(next[1], { note: '<p>second</p>', added_by: 'Administrator', added_on: '2026-11-17 22:00:00' })
        assert.deepEqual(withNote([], '<p>x</p>', undefined, undefined), [{ note: '<p>x</p>' }], 'who and when are only added when known')
    })

    it('does not add the same note again when it is the same run trying twice (an identical note added minutes ago): a workflow run is at-least-once', () => {
        const existing = [{ note: '<p>same</p>', added_by: 'u', added_on: '2026-11-17 22:00:00' }]
        assert.equal(withNote(existing, '<p>same</p>', 'u', '2026-11-17 22:00:03'), null)
        assert.equal(withNote(existing, '<p>same</p>', 'u', '2026-11-17 22:09:00'), null)
    })

    it('gives the same words sent LATER their own note: someone who writes twice has two notes, however alike', () => {
        const existing = [{ note: '<p>same</p>', added_by: 'u', added_on: '2026-11-17 22:00:00' }]
        const later = withNote(existing, '<p>same</p>', 'u', '2026-11-17 22:20:00')!
        assert.equal(later.length, 2)
        assert.equal(later[1]!.note, '<p>same</p>')
        assert.ok(RETRY_WINDOW_MS <= 10 * 60_000, 'a short window: only a retry of the same run')
    })

    it('never takes a note for a repeat when the time is not known: a contact not recorded is worse than a note too many', () => {
        assert.equal(withNote([{ note: '<p>same</p>', added_on: '2026-11-17 22:00:00' }], '<p>same</p>', 'u', undefined)!.length, 2)
        assert.equal(withNote([{ note: '<p>same</p>' }], '<p>same</p>', 'u', '2026-11-17 22:00:00')!.length, 2, 'and a note with no time is not a recent one')
    })

    it('writes a datetime the way Frappe stores it, in the ERPNext\'s own time zone', () => {
        assert.equal(frappeDatetime(new Date('2026-11-17T21:30:05Z'), 'Africa/Lagos'), '2026-11-17 22:30:05')
        assert.equal(frappeDatetime(new Date('2026-11-17T21:30:05Z'), 'UTC'), '2026-11-17 21:30:05')
        assert.equal(frappeDatetime(new Date(), 'Not/AZone'), undefined)
    })
})
