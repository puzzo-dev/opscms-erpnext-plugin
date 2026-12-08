import type { Config } from 'payload'

/** The names of what the plugin reports. A workflow stores the name, so one is never renamed. */
export const EVENTS = {
    CONNECTION_FAILED: 'erpnext.connection.failed',
    CONNECTION_RESTORED: 'erpnext.connection.restored',
    LEAD_CONVERTED: 'erpnext.lead.converted',
} as const

/** Every event the plugin raises, as the platform offers it to workflows. */
export const erpnextEvents = [
    { name: EVENTS.CONNECTION_FAILED, label: 'ERPNext Connection Failed', meaning: 'A site\'s ERPNext connection stopped working.' },
    { name: EVENTS.CONNECTION_RESTORED, label: 'ERPNext Connection Restored', meaning: 'A site\'s ERPNext connection works again.' },
    { name: EVENTS.LEAD_CONVERTED, label: 'ERPNext — Lead Converted (a Customer was made from a Lead)', meaning: 'ERPNext made a Customer from a Lead, so the Lead is converted. The data carries the Lead\'s name, email addresses and phone numbers.' },
]

/**
 * The config's `custom` with the plugin's events in the platform's list (`workflowEvents`). An entry already there for one of them is replaced.
 * A platform that keeps no such list ignores it.
 */
export function customWithEvents(custom: Config['custom']): NonNullable<Config['custom']> {
    const listed = (custom?.workflowEvents ?? []) as Array<{ name: string }>
    const declared = erpnextEvents.map((event) => ({ ...event, raisedBy: 'erpnext-sync' }))
    return {
        ...custom,
        workflowEvents: [...listed.filter((entry) => !declared.some((event) => event.name === entry.name)), ...declared],
    }
}
