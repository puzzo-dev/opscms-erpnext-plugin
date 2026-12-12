import { platform } from 'opscms-sdk'
import type { WorkflowActionContext, WorkflowStepResult } from 'opscms-sdk'

import { authHeaders, getCredentials } from '../connection'
import { erpFetch } from '../utils/network'

/**
 * The workflow step that adds a NOTE to an ERPNext document: one more row in its Notes table (a Lead's "Notes" section, which keeps any number of notes).
 * Not a Comment: a Comment is a line in the document's timeline, and not what the Notes section shows.
 *
 * It is a "trigger ERPNext, PUT" step whose field mapping has an `add_note` row (the text of the note, a template such as `{{doc.values.message}}`) and a `doc_name`
 * row (which document, such as `{{lead_name}}`); the plugin's `trigger_erp` step hands such a step to this action (steps/triggerErp.ts, isAddNoteStep). The text is plain text: it is
 * HTML-escaped, so a visitor's message can never put markup into ERPNext's desk, and its line breaks are kept. The note records who added it (the user the
 * connection acts as) and when (ERPNext's own time zone), because ERPNext does not fill those in for a row added through its API.
 *
 * Every contact is its own note, however alike: someone who writes twice has two notes, even if the words are the same. The one thing that is not added is a REPEAT OF THE
 * SAME RUN: a workflow run is at-least-once (a job that failed after this step is run again), so a note with the same text that was added in the last few minutes
 * (RETRY_WINDOW_MS) is that run's own earlier attempt, and is not added again. The same words sent later are a new contact and get a new note.
 */
export const RETRY_WINDOW_MS = 10 * 60_000
export const ADD_NOTE_FIELD = 'add_note'
export const ADD_NOTE_DOC_FIELD = 'doc_name'

/** Whether a step (as stored: a trigger-ERPNext block) is an "add a note" step. */
export function isAddNoteStep(step: { blockType?: unknown; action?: unknown; field_mapping?: unknown }): boolean {
    if (step.blockType !== 'trigger_erp' || String(step.action ?? '').toUpperCase() !== 'PUT') return false
    return Array.isArray(step.field_mapping) && step.field_mapping.some((row) => (row as { target_field?: unknown })?.target_field === ADD_NOTE_FIELD)
}

/** The text of a note as the HTML ERPNext's Text Editor holds: escaped, with its line breaks. */
export function noteHtml(text: string): string {
    const escaped = text.trim().replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
    return escaped ? `<p>${escaped.replace(/\r?\n/g, '<br>')}</p>` : ''
}

type NoteRow = { name?: string | number; note?: string; added_by?: string; added_on?: string } & Record<string, unknown>

/** A Frappe datetime ("YYYY-MM-DD HH:mm:ss", in the ERPNext's own time zone) as a number, for telling how far apart two are; NaN when it is not one. */
const frappeMs = (value: string | undefined): number => (value ? Date.parse(`${value.slice(0, 19).replace(' ', 'T')}Z`) : Number.NaN)

/**
 * The document's notes with the new one added, or null when this is a repeat of the same run (a note with the same text added within RETRY_WINDOW_MS of `addedOn`).
 * When the time is not known (`addedOn` is missing) nothing is taken for a repeat: a note too many is better than a contact that is not recorded.
 */
export function withNote(existing: NoteRow[], html: string, addedBy: string | undefined, addedOn: string | undefined): NoteRow[] | null {
    const now = frappeMs(addedOn)
    if (existing.some((row) => (row.note ?? '').trim() === html && Math.abs(now - frappeMs(row.added_on)) < RETRY_WINDOW_MS)) return null
    return [...existing, { note: html, ...(addedBy ? { added_by: addedBy } : {}), ...(addedOn ? { added_on: addedOn } : {}) }]
}

/** "YYYY-MM-DD HH:mm:ss" in a time zone, the way Frappe stores a datetime. */
export function frappeDatetime(date: Date, timeZone: string): string | undefined {
    try {
        const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(date).map((p) => [p.type, p.value]))
        return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`
    } catch {
        return undefined
    }
}

/** What the handler reads of a step: the fields the `trigger_erp` step gives it. */
export type AddNoteContext = Pick<WorkflowActionContext, 'payload' | 'req'> & {
    workflowContext: Record<string, unknown>
    step: { target_doctype?: string | null; field_mapping?: unknown; result_key?: string | null }
}

export async function erpAddNoteHandler(ctx: AddNoteContext): Promise<WorkflowStepResult> {
    const { payload, workflowContext, step } = ctx
    const siteSlug = workflowContext.siteSlug as string
    const creds = await getCredentials(payload, siteSlug)
    if (!creds) return { success: false, error: `Missing ERP credentials for site: ${siteSlug}` }

    const doctype = step.target_doctype
    if (!doctype) return { success: false, error: 'adding a note needs the document type' }
    const mapping = (step.field_mapping ?? {}) as Record<string, string>
    const docName = platform().notifications.renderTemplate(String(mapping[ADD_NOTE_DOC_FIELD] ?? ''), workflowContext).trim()
    if (!docName) return { success: false, error: `adding a note needs the document it goes on (${ADD_NOTE_DOC_FIELD})` }
    const html = noteHtml(platform().notifications.renderTemplate(String(mapping[ADD_NOTE_FIELD] ?? ''), workflowContext))
    const prefix = step.result_key || 'erp'
    // Nothing to say (a form without a message): no empty note.
    if (!html) return { success: true, warning: 'no message to add as a note', data: { [`${prefix}_name`]: docName, erp_company: creds.company } }

    const call = async (path: string, method = 'GET', body?: object): Promise<{ data?: unknown; message?: unknown }> => {
        const res = await erpFetch(`${creds.url}${path}`, { method, headers: { ...authHeaders(creds), 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30_000) })
        const text = await res.text()
        if (!res.ok) throw new Error(`ERPNext ${method} ${path} → ${res.status}: ${text.slice(0, 200)}`)
        return JSON.parse(text) as { data?: unknown; message?: unknown }
    }
    const path = `/api/resource/${encodeURIComponent(doctype)}/${encodeURIComponent(docName)}`
    try {
        const current = ((await call(path)).data ?? {}) as { notes?: NoteRow[] }
        // Who and when are best effort: a note without them is still a note.
        const user = await call('/api/method/frappe.auth.get_logged_user').then((r) => (typeof r.message === 'string' ? r.message : undefined)).catch(() => undefined)
        const zone = await call(`/api/method/frappe.client.get_single_value?doctype=${encodeURIComponent('System Settings')}&field=time_zone`).then((r) => (typeof r.message === 'string' ? r.message : undefined)).catch(() => undefined)
        const notes = withNote(current.notes ?? [], html, user, zone ? frappeDatetime(new Date(), zone) : undefined)
        if (notes === null) return { success: true, data: { [`${prefix}_name`]: docName, [`${prefix}_deduped`]: true, erp_company: creds.company } }
        await call(path, 'PUT', { notes })
        return { success: true, data: { [`${prefix}_name`]: docName, erp_company: creds.company } }
    } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : String(error) }
    }
}
