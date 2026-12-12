import type { Payload, PayloadRequest } from 'payload'

import { platform } from 'opscms-sdk'

import type { EmitSystemEventFn } from '../types'

/** Raises one of the plugin's events through the platform, so the workflows of the site that listen to it run. */
export const platformEmit: EmitSystemEventFn = (payload: Payload, eventName: string, event: Record<string, unknown>, req?: PayloadRequest) =>
    platform().automation.emitSystemEvent(payload, eventName, event as { siteSlug?: string; error?: string; data?: Record<string, unknown> }, req)
