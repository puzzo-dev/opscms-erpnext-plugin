import type { Endpoint, PayloadRequest } from 'payload'

import { platform } from 'opscms-sdk'

/**
 * POST /api/erpnext/link-customer/:id
 *
 * Internal-only endpoint that links a Payload customer to its ERPNext Customer id.
 * Only the platform's own servers may call it: the request must carry a service secret (`internal` of the platform).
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

            await req.payload.update({
                collection: 'customers' as never,
                id,
                data: { erpnextCustomer, erpnextSyncedAt: new Date().toISOString() } as never,
                overrideAccess: true,
            })

            return Response.json({ success: true })
        } catch (error) {
            req.payload.logger.error({ err: error, msg: 'Error linking erpnext customer' })
            return Response.json({ error: 'Internal server error' }, { status: 500 })
        }
    },
}
