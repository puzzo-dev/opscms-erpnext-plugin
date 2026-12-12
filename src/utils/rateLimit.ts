import type { PayloadRequest } from 'payload'

import { platform } from 'opscms-sdk'

/** Throttling, as the platform does it (it keeps the counts, shared between servers when it has a shared store). */
export function checkRateLimit(key: string, maxRequests: number, windowMs: number): Promise<{ allowed: true } | { allowed: false; retryAfterMs: number }> {
    return platform().rateLimit.check(key, maxRequests, windowMs)
}

/** A key for the caller's address. */
export function getClientIp(req: PayloadRequest): string {
    return platform().rateLimit.clientIp(req)
}

/**
 * The key a PUBLIC endpoint limits by: the visitor a storefront relays when there is one, else the caller's address. Without it every visitor of a
 * storefront looks like the storefront's server and shares one limit.
 */
export function getVisitorKey(req: PayloadRequest): string {
    const services = platform().rateLimit
    return services.visitorKey ? services.visitorKey(req) : services.clientIp(req)
}
