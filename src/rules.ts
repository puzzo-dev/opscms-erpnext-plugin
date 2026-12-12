import { collectionRules } from 'opscms-sdk'
import type { CollectionRules } from 'opscms-sdk'
import type { CollectionConfig } from 'payload'

/**
 * What the plugin tells the platform about each of its collections (opscms-sdk, `collectionRules`). The platform keeps no list of them.
 *
 * All four are closed to workflows, which is the platform's default: a rule of the sync, a connection's secret or a failed forward is not something a
 * workflow may write. A rule or a secret written by a workflow would outlive the workflow that made it.
 */

type Row = Record<string, unknown> | undefined

/**
 * The currency of the company a connection is set to, or an empty string when the connection is off or ERPNext has not told it. The shop's prices follow
 * it (the `erp.companyCurrency` capability), so a site's website is refreshed when this changes. A connection is saved often (a token renewed), and
 * those saves change nothing a website shows.
 */
export function companyCurrencyOf(row: Row): string {
    if (!row || row.isActive !== true || !Array.isArray(row.availableCompanies)) return ''
    const own = (row.availableCompanies as Array<{ name?: unknown; default_currency?: unknown }>).find((company) => company.name === row.erpnextCompany)
    return typeof own?.default_currency === 'string' ? own.default_currency : ''
}

const RULES: Record<string, CollectionRules> = {
    // The connection and its keys: one row per site. A site that has not switched the plugin on is given none of them.
    'erpnext-config': {
        settings: true,
        // One row per site: the table has no unique index on the site, so the platform keeps the rule.
        onePerSite: true,
        refreshesWebsiteWhen: (after, before) => companyCurrencyOf(after) !== companyCurrencyOf(before),
    },
    // How records of ERPNext become rows of a collection. A site may have many.
    'erpnext-sync-rules': { settings: true },
    // A forward that failed, kept to be tried again. It belongs to the site's old life: a redesign does not carry it over.
    'erpnext-dead-letters': { settings: false, keptOnRedesign: false },
    // What the ten-minute check found, one row per rule and one for orders, written only by the check.
    'erp-sync-checks': { settings: false, keptOnRedesign: false },
}

/** The collection with the plugin's rules for it. A collection the plugin adds must have an entry above, so that none gets the defaults by being forgotten. */
export function withErpRules(collection: CollectionConfig): CollectionConfig {
    const rules = RULES[collection.slug]
    if (!rules) throw new Error(`The ERPNext plugin says nothing about its collection "${collection.slug}" (src/rules.ts).`)
    return collectionRules(collection, rules)
}
