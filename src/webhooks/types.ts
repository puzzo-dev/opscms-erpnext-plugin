/** The webhooks that tell the CMS when something changes in ERPNext (lib/erpWebhooks.ts). */

/** The events a webhook can be made for: a save and a delete for every DocType, and for a submittable one (a Sales Order) also its cancellation and a change after it was submitted. */
export type ErpWebhookEvent = 'on_update' | 'on_trash' | 'on_cancel' | 'on_update_after_submit'

/** A webhook ERPNext should have for one sync rule: one for saves, one for deletes, and for a submittable DocType one each for a cancellation and a change after submit. */
export type ErpWebhookPlan = {
    /** The sync rule it is for, and that rule's name. */
    ruleId: number | string | null
    ruleLabel: string
    /** The ERPNext DocType the webhook watches. */
    doctype: string
    /** When ERPNext fires it: `on_update` (a save, including a new record), `on_trash` (a delete), `on_cancel` (a cancellation) or `on_update_after_submit` (a change to a submitted record). */
    docevent: ErpWebhookEvent
    /** The Jinja condition that keeps records the rule does not want from being sent, or null for none. */
    condition: string | null
    /** The Jinja template of the request body (see the receiver's contract: `{ event, doctype, data }`). */
    json: string
    /** Filters of the rule that could not be turned into a condition, so the rule's filter is not applied on the ERPNext side for them. */
    skipped: string[]
}

/** What setting the webhooks up did, for the person who pressed the button. */
export type ErpWebhookSetupResult = {
    ok: boolean
    /** The address ERPNext posts to. */
    url: string
    /** True when a new secret was made (the first time), false when the stored one was reused. */
    newSecret: boolean
    webhooks: Array<{ doctype: string; docevent: string; rule: string; ruleId?: number | string | null; action: 'created' | 'updated' | 'failed'; error?: string; skipped: string[] }>
    error?: string
}

/** Where a webhook for one DocType stands in ERPNext. */
export type ErpWebhookState = 'enabled' | 'disabled' | 'missing'

/** What exists in ERPNext for each DocType the site's active sync rules cover (lib/erpWebhooks.ts, `webhookStatus`). */
export type ErpWebhookStatus = {
    ok: boolean
    url: string
    error?: string
    /** Where the webhook that tells the site a Lead became a customer stands in ERPNext. Absent when the site has no working connection. */
    leadConversion?: ErpWebhookState
    doctypes: Array<{
        doctype: string
        /** The labels of the sync rules that need a webhook on this DocType. */
        rules: string[]
        /** The ids of those rules. */
        ruleIds: Array<number | string>
        /** The webhook that fires when a record is saved, and the one that fires when it is deleted. */
        save: ErpWebhookState
        /** null for a rule that only updates what exists: it deletes nothing, so it has no delete webhook. */
        remove: ErpWebhookState | null
        /** Only for a submittable DocType (ERPNext refuses these two events on any other): the webhook for a cancellation and the one for a change after submit. Null when the DocType is not submittable. */
        cancel: ErpWebhookState | null
        afterSubmit: ErpWebhookState | null
    }>
}
