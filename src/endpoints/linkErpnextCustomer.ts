import type { Endpoint, PayloadRequest } from 'payload'

import { platform } from 'opscms-sdk'

import { shopCapability } from '../shopCapabilities'

/**
 * POST /api/erpnext/link-customer/:id
 *
 * Internal-only endpoint that links a customer to its ERPNext Customer id.
 * Only the platform's own servers may call it: the request must carry a service secret (`internal` of the platform).
 *
 * The customer's ERPNext id is a field of the shop (the shop adds it to the platform's customers), so the plugin does not write it. It asks the shop
 * to (`commerce.linkErpCustomer`). A platform without a shop has nothing to link to and answers 404.
 *
 * The path is namespaced under `/erpnext/` — NOT under `/customers/` — deliberately: a
 * config-level endpoint whose path begins with a collection slug (`/customers/...`) is
 * shadowed by that collection's default REST handler and returns "Route not found".
 */
export const linkErpnextCustomerEndpoint: Endpoint = {
    path: '/erpnext/link-customer/:id',
    method: 'post',
    handler: async (req: PayloadRequest) => {
        try {
            if (!platform().internal.isInternal(req)) {
                return Response.json({ error: 'Unauthorized internal API access' }, { status: 403 })
            }

            const { id } = req.routeParams as { id: string }
            const body = req.json ? await req.json() : (req as unknown as { body: Record<string, unknown> }).body
            const { erpnextCustomer } = body as { erpnextCustomer?: string }

            if (!erpnextCustomer) {
                return Response.json({ error: 'erpnextCustomer is required' }, { status: 400 })
            }

            const link = shopCapability('commerce.linkErpCustomer')
            if (!link) return Response.json({ error: 'No shop is installed to keep the link.' }, { status: 404 })
            await link(req, id, erpnextCustomer)

            return Response.json({ success: true })
        } catch (error) {
            req.payload.logger.error({ err: error, msg: 'Error linking erpnext customer' })
            return Response.json({ error: 'Internal server error' }, { status: 500 })
        }
    },
}
