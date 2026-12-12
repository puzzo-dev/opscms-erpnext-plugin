import { VOCABULARY_VERSION, hostErrors } from 'opscms-sdk'
import type { ActionFn, Block, ScreenContext, ScreenDocument, ScreenFn } from 'opscms-sdk'
import type { CollectionSlug } from 'payload'

import { checkRateLimit } from '../utils/rateLimit'
import { setupErpWebhooks, webhookStatus } from '../webhooks/webhooks'
import type { ErpWebhookSetupResult, ErpWebhookState, ErpWebhookStatus } from '../webhooks/types'

/**
 * The ERPNext webhooks, on the page of a sync rule and on the page of an ERPNext connection.
 *
 *   on a sync rule       the rule's own DocType: is the "when saved" webhook there and on, is the "when deleted" one, and a button for that DocType
 *   on the connection    every DocType the site's active rules cover, in a table, and a button for all of them
 *
 * What is shown is read from ERPNext itself (never guessed). The plugin makes the secret that signs the webhooks, keeps it, and never shows it. Pressing the
 * button again brings the webhooks up to date after a rule changes.
 */

const WORDS: Record<ErpWebhookState, string> = { enabled: 'on', disabled: 'switched off', missing: 'not created' }

type Scope = 'rule' | 'site'
interface Where {
    scope: Scope
    siteId: string | number
    ruleId?: string | number
}

const drawn = (blocks: Block[]): ScreenDocument => ({ vocabulary: VOCABULARY_VERSION, blocks })

/** The site (and, on a rule's page, the rule) the screen is about, read as the signed-in person. Null for a page that is not saved yet. */
async function whereOf(context: ScreenContext): Promise<Where | null> {
    const { document, req, user } = context
    if (!document || document.id === undefined) return null
    const scope: Scope | null = document.collection === 'erpnext-sync-rules' ? 'rule' : document.collection === 'erpnext-config' ? 'site' : null
    if (!scope) return null
    const found = (await req.payload
        .findByID({ collection: document.collection as unknown as CollectionSlug, id: document.id, depth: 0, user, overrideAccess: false, req })
        .catch(() => null)) as unknown as { site?: number | string | { id?: number | string } | null } | null
    const raw = found?.site
    const siteId = typeof raw === 'object' && raw !== null ? raw.id : raw
    if (siteId === undefined || siteId === null) return null
    return { scope, siteId, ...(scope === 'rule' ? { ruleId: document.id } : {}) }
}

const state = (value: ErpWebhookState | null, none: string): string => (value === null ? none : WORDS[value])

function blocksFor(where: Where | null, status: ErpWebhookStatus | null, result: ErpWebhookSetupResult | null): Block[] {
    const heading: Block = { type: 'heading', level: 3, text: 'ERPNext webhooks' }
    const about: Block = {
        type: 'text',
        muted: true,
        text: 'Webhooks tell this site the moment a record changes in ERPNext (a new record, an edit such as a new price, or a deletion), so the website shows it without waiting for the next check.',
    }
    if (!where) return [heading, { type: 'alert', tone: 'info', text: 'Save the document first. Then you can set up the webhooks.' }]
    const rows = (status?.doctypes ?? []).filter((d) => where.scope !== 'rule' || d.ruleIds.map(String).includes(String(where.ruleId)))
    const label = where.scope === 'rule' && rows[0] ? `Set up the ERPNext webhooks for ${rows[0].doctype}` : 'Set up the ERPNext webhooks'
    const blocks: Block[] = [heading, about]
    blocks.push({ type: 'button', label, tone: 'secondary', action: { action: 'webhooks-setup' }, disabled: where.scope === 'rule' && rows.length === 0 })
    if (status?.error) blocks.push({ type: 'alert', tone: 'error', text: status.error })
    if (status && !status.ok) blocks.push({ type: 'button', label: 'Check again', tone: 'secondary', action: { action: 'webhooks-refresh' } })
    if (status?.ok && rows.length === 0) {
        blocks.push({ type: 'text', text: where.scope === 'rule' ? 'This rule is not active, so it needs no webhook.' : 'This site has no active sync rule, so only the webhook for a converted Lead is needed.' })
    }
    if (rows.length > 0) {
        blocks.push({
            type: 'table',
            columns: [
                { key: 'doctype', label: 'DocType' },
                { key: 'rules', label: 'Used by' },
                { key: 'save', label: 'Saved or changed' },
                { key: 'remove', label: 'Deleted' },
                { key: 'cancel', label: 'Cancelled' },
                { key: 'afterSubmit', label: 'Changed after submit' },
            ],
            rows: rows.map((d) => ({
                doctype: d.doctype,
                rules: d.rules.join(', '),
                save: WORDS[d.save],
                remove: state(d.remove, 'not needed (this rule only updates)'),
                cancel: state(d.cancel, '-'),
                afterSubmit: state(d.afterSubmit, '-'),
            })),
        })
    }
    if (where.scope === 'site' && status?.ok && status.leadConversion) {
        blocks.push({ type: 'text', text: `A Lead that became a customer (a Customer made from a Lead): ${WORDS[status.leadConversion]}` })
    }
    if (result && !result.ok) {
        if (result.error) blocks.push({ type: 'alert', tone: 'error', text: result.error })
        for (const w of result.webhooks.filter((x) => x.action === 'failed')) {
            blocks.push({ type: 'alert', tone: 'error', text: `${w.doctype}${w.docevent === 'all' ? ` (${w.rule})` : ` (${w.docevent})`}: ${w.error ?? 'failed'}` })
        }
    }
    const skipped = Array.from(new Set((result?.webhooks ?? []).flatMap((w) => w.skipped)))
    if (skipped.length > 0) blocks.push({ type: 'text', muted: true, text: `Filters ERPNext cannot apply itself (the site still applies them when it pulls): ${skipped.join('; ')}` })
    return blocks
}

async function draw(where: Where | null, result: ErpWebhookSetupResult | null, context: ScreenContext): Promise<ScreenDocument> {
    const status = where ? await webhookStatus(context.req, where.siteId).catch((error): ErpWebhookStatus => ({ ok: false, url: '', error: error instanceof Error ? error.message : 'Could not read the webhooks.', doctypes: [] })) : null
    return drawn(blocksFor(where, status, result))
}

export const webhooksScreen: ScreenFn = async (context) => draw(await whereOf(context), null, context)

export const webhooksAction: ActionFn = async (context) => {
    const where = await whereOf(context)
    if (!where) throw hostErrors().api('Save the document first.', 400, undefined, true)
    if (context.action === 'webhooks-refresh') return { screen: await draw(where, null, context) }
    const userId = (context.user as unknown as { id?: number | string } | null)?.id ?? 'unknown'
    const limit = await checkRateLimit(`erp-webhook-setup:${userId}`, 10, 10 * 60_000)
    if (!limit.allowed) throw hostErrors().api('Too many tries. Wait a few minutes.', 429, undefined, true)
    const result = await setupErpWebhooks(context.req, where.siteId, where.ruleId)
    return {
        screen: await draw(where, result, context),
        message: result.ok
            ? { tone: 'success', text: 'ERPNext will now tell this site when something changes.' }
            : { tone: 'error', text: result.error ?? 'Some webhooks could not be set up.' },
    }
}
