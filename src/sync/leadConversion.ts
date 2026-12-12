import type { PayloadRequest } from 'payload'

import { platform } from 'opscms-sdk'

import { authHeaders } from '../connection'
import type { EmitSystemEventFn, ERPNextCredentials } from '../types'
import { erpFetch } from '../utils/network'
import { EVENTS } from '../events'

/**
 * A Lead ERPNext converted, as the ERPNext webhooks tell it, reported to the platform (`conversions.leadConverted`) and raised as the `erpnext.lead.converted` event with the person's email addresses and phone
 * numbers. The platform reports it to the site's Google Analytics for the visitor whose form became the Lead; nothing is written to ERPNext.
 *
 * ERPNext 15 marks a Lead Converted with a direct database write when a Customer is made from it, which runs no hook, so no webhook on the Lead hears it. The Customer
 * it makes is saved normally and names the Lead (`lead_name`), so the signal is a Customer webhook (After Insert). A Lead someone sets to Converted by hand is saved
 * normally, so a Lead webhook (On Update, status Converted) is heard too. Either may come more than once; the platform reports a person once.
 */

const LEAD_LOOKUP_TIMEOUT_MS = 8000

export interface ConvertedLeadContact {
    name: string
    emails: string[]
    phones: string[]
    /** The Customer made from it, when that is how it was heard of. */
    customer?: string
}

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')

/** The Lead a delivery says was converted, or null: a Customer made from a Lead, or a Lead whose status is Converted. */
export function convertedLeadName(doctype: string, data: Record<string, unknown>): string | null {
    if (doctype === 'Customer') return text(data.lead_name) || null
    if (doctype === 'Lead' && text(data.status) === 'Converted') return text(data.name) || null
    return null
}

/** The email addresses and phone numbers a Lead (or the Customer made from it) holds, each once. */
export function contactOf(doc: Record<string, unknown>): { emails: string[]; phones: string[] } {
    const unique = (values: string[]) => [...new Set(values.filter(Boolean))]
    return {
        emails: unique([text(doc.email_id).toLowerCase()]),
        phones: unique([text(doc.mobile_no), text(doc.phone), text(doc.whatsapp_no)]),
    }
}

/** The Lead as ERPNext holds it, or null when it cannot be read. */
async function readLead(creds: ERPNextCredentials, name: string): Promise<Record<string, unknown> | null> {
    try {
        const res = await erpFetch(`${creds.url}/api/resource/Lead/${encodeURIComponent(name)}`, {
            method: 'GET',
            headers: authHeaders(creds),
            signal: AbortSignal.timeout(LEAD_LOOKUP_TIMEOUT_MS),
        })
        if (!res.ok) return null
        const body = (await res.json()) as { data?: Record<string, unknown> }
        return body.data && typeof body.data === 'object' ? body.data : null
    } catch {
        return null
    }
}

/** Who the converted Lead is: from the Lead delivered, or, for a Customer, from the Lead it names (read from ERPNext), with the Customer's own details as a fallback. */
export async function convertedLeadContact(
    doctype: string,
    data: Record<string, unknown>,
    leadName: string,
    creds: ERPNextCredentials | null,
): Promise<ConvertedLeadContact> {
    if (doctype === 'Lead') return { name: leadName, ...contactOf(data) }
    const lead = creds ? await readLead(creds, leadName) : null
    const fromLead = lead ? contactOf(lead) : { emails: [], phones: [] }
    const fromCustomer = contactOf(data)
    return {
        name: leadName,
        emails: [...new Set([...fromLead.emails, ...fromCustomer.emails])],
        phones: [...new Set([...fromLead.phones, ...fromCustomer.phones])],
        customer: text(data.name) || undefined,
    }
}

/**
 * Tells of the conversion twice, each on its own: the platform is asked to report it to the site's analytics (`conversions.leadConverted`), and the event is raised for
 * the site's workflows. A fault in one does not stop the other. True when the event was raised; false when it could not be (no host emitter, nothing to find the person
 * by, or the emitter failed). The platform's report is never held up by the event, and its fault is logged.
 */
export async function raiseLeadConverted(
    req: PayloadRequest,
    emit: EmitSystemEventFn | undefined,
    siteSlug: string,
    contact: ConvertedLeadContact,
): Promise<boolean> {
    if (!emit || (!contact.emails.length && !contact.phones.length)) return false
    try {
        await platform().conversions.leadConverted(req.payload, siteSlug, { name: contact.name, emails: contact.emails, phones: contact.phones })
    } catch (err) {
        req.payload.logger.warn(`[ERPNext-Sync] Lead ${contact.name} converted, but the platform could not report it: ${err instanceof Error ? err.message : String(err)}`)
    }
    try {
        await emit(req.payload, EVENTS.LEAD_CONVERTED, { siteSlug, data: { lead: contact } }, req)
        return true
    } catch (err) {
        req.payload.logger.warn(`[ERPNext-Sync] Lead ${contact.name} converted, but the event could not be raised: ${err instanceof Error ? err.message : String(err)}`)
        return false
    }
}
