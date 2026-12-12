import type { PluginDocGroup } from 'opscms-sdk'

/**
 * The plugin's section of the platform's API reference, shown while the plugin is installed (`definePlugin({ docs })`). Each statement is written from the
 * code of the endpoint it describes (src/endpoints).
 */
export const erpnextDocs: PluginDocGroup[] = [
    {
        id: 'erpnext-sync',
        title: 'ERPNext sync (Opscloud Sync)',
        intro:
            'Provided by the Opscloud Sync plugin. A site connects to its own ERPNext on its ERP connection page. ERPNext sends changes to the platform at the address below, and the platform changes the site\'s records by the sync rules. The page shows the address and the secret.',
        endpoints: [
            {
                method: 'POST',
                path: '/erpnext-sync',
                summary:
                    'ERPNext tells the platform that a record changed. The site\'s ERP connection page shows the address, ready to paste into an ERPNext Webhook (Request Method POST, JSON). The site\'s sync rules decide what a delivery changes. One delivery needs no rule: a Customer made from a Lead (`lead_name` set), or a Lead set to Converted. The platform reports it to the site\'s Google Analytics as `close_convert_lead`, once, for the visitor whose form became the Lead (found by email or phone).',
                audience: 'signed',
                parameters: [
                    { name: 'site', in: 'query', description: 'The site\'s slug.', required: true },
                    {
                        name: 'x-frappe-webhook-signature',
                        in: 'header',
                        description: 'HMAC-SHA256 of the body under the webhook secret saved on the site\'s ERP connection, in base64. ERPNext sends it when the webhook\'s Enable Security is on. The header `x-erpnext-signature` carries the same value in hex.',
                        required: true,
                    },
                ],
                returns: '200 when the site\'s sync rules have applied the change. It has `leadConverted` when the delivery was a converted Lead.',
                errors: [
                    [400, 'No `site` given, the body is not JSON, it has no document type, or no sync rule exists for that document type (and it is not a converted Lead).'],
                    [401, 'The signature is wrong.'],
                    [403, 'The connection has no webhook secret yet.'],
                    [404, 'No such site, or no active ERP connection.'],
                    [413, 'The body is too large.'],
                ],
            },
            {
                method: 'POST',
                path: '/retry-dead-letters',
                summary: 'Tries again the forwards to ERPNext that failed and are kept as dead letters. An admin calls it from the admin pages, or a schedule calls it.',
                audience: 'signed-in',
                parameters: [
                    { name: 'limit', in: 'query', description: 'The most letters to try. Default 20, at most 100.' },
                    { name: 'site', in: 'query', description: 'The site\'s slug. A site\'s admin must name a site of their own organization. The platform owner may leave it out to try every site.' },
                ],
                returns: '`{ processed, results: [{ id, status, detail }] }`, one entry for each letter tried. `status` is `success`, `failed`, `skipped` or `error`.',
                errors: [[403, 'The caller is not an admin, or may not act on that site.'], [404, 'Unknown site.']],
            },
            {
                method: 'POST',
                path: '/erpnext/link-customer/:id',
                summary: 'Saves the ERPNext Customer id on a customer. The shop keeps the id: the plugin asks the shop to save it.',
                audience: 'internal',
                parameters: [
                    { name: 'id', in: 'path', description: 'The customer\'s id.', required: true },
                    { name: 'erpnextCustomer', in: 'body', description: 'The ERPNext Customer id.', required: true },
                ],
                returns: '`{ success: true }`.',
                errors: [[400, '`erpnextCustomer` is missing.'], [403, 'The request has no service secret.'], [404, 'No shop is installed.']],
            },
        ],
    },
]
