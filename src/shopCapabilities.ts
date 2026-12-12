import type { CapabilityService } from 'opscms-sdk'
import type { Payload, PayloadRequest } from 'payload'

/**
 * What the plugin asks of the shop, when one is installed. The shapes are written here, so that this plugin builds without the shop: the shop offers
 * the same names under `commerce.*`. The platform hands over the capability service when it applies the plugin (bundle.ts).
 */
export interface ShopCapabilities {
    /** Saves the ERPNext Customer id on the customer. */
    'commerce.linkErpCustomer': (req: PayloadRequest, customerId: number | string, erpnextCustomer: string) => Promise<void>
    /** How many orders older than `before` (a time) were meant to reach ERPNext and have not. */
    'commerce.staleErpOrders': (payload: Payload, siteId: number | string, before: string) => Promise<number>
}

let service: CapabilityService | null = null

/** The platform hands the plugin this when it applies it. */
export const keepCapabilities = (given: CapabilityService | null): void => {
    service = given
}

/** What the shop offers under this name, or undefined when no shop is installed or it is older. */
export const shopCapability = <K extends keyof ShopCapabilities>(name: K): ShopCapabilities[K] | undefined =>
    service?.capability(name as never) as ShopCapabilities[K] | undefined
