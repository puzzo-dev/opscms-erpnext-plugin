import type { PayloadRequest, TaskConfig } from 'payload'

import { runErpSyncCheck } from '../syncCheck/check'
import type { ErpSyncCheckTask } from '../syncCheck/types'

/**
 * Every ten minutes: pull what changed in ERPNext, and report the orders that did not reach it (see syncCheck/check.ts). Results are written to the ERPNext Sync
 * Checks list, one row per sync rule plus one for orders.
 *
 * No retries: the next run ten minutes on is the retry, and it starts from the same place (a failed pull leaves its cursor where it was). The job keeps the name
 * `erpSyncCheck`, which the platform's database already knows (a job's name has to be in its list of job names).
 */
export const erpSyncCheck: TaskConfig<ErpSyncCheckTask> = {
  slug: 'erpSyncCheck',
  label: 'Check the ERPNext link',
  schedule: [{ cron: '*/10 * * * *', queue: 'default' }],
  inputSchema: [],
  outputSchema: [],
  retries: 0,
  handler: async ({ req }: { req: PayloadRequest }) => {
    const totals = await runErpSyncCheck(req)
    return { output: totals }
  },
}
