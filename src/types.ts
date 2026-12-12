import type { PayloadRequest } from 'payload'

export type UserWithRole = {
    id: string | number
    role: 'super-admin' | 'admin' | 'editor' | string
    email?: string
    organization?: string | number | { id: string | number } | null
    site?: string | number | { id: string | number } | null
}

export interface ERPNextCompany {
    name: string
    company_name: string
    country?: string
    default_currency?: string
}

export interface ERPNextCredentials {
    url: string
    /** Present when authMethod is 'api_key' (the default) or unset. */
    apiKey?: string
    apiSecret?: string
    /** Present when authMethod is 'oauth' — already refreshed if it had expired. */
    oauthAccessToken?: string
    authMethod?: 'api_key' | 'oauth'
    company?: string
    autoInjectCompany?: boolean
}

export interface ERPNextWebhookPayload {
    doctype?: string
    name?: string
    event?: string
    data?: Record<string, unknown>
    [key: string]: unknown
}

/** Structured logger signature used by ERPNext sync endpoints. */
export type LogFn = (level: 'info' | 'warn' | 'error', msg: string, meta?: Record<string, unknown>) => void

/** Raises one of the platform's system events (what workflows listen to). The platform's own is `platform().automation.emitSystemEvent`; see utils/automation.ts. */
export type EmitSystemEventFn = (
    payload: any,
    eventName: string,
    data: Record<string, unknown>,
    req?: any,
) => Promise<unknown>
