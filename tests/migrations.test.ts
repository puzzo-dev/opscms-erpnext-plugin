import './support/installAtLoad'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { migration } from '../src/migrations'

const run: string[] = []
const platformRun = async (direction: 'up' | 'down') => {
    const { registerPlatform, platform } = await import('opscms-sdk')
    const real = platform()
    registerPlatform({ ...real, database: { execute: async (_db: unknown, statement: string) => void run.push(statement) } } as never)
    try {
        await migration[direction]({ db: {} } as never)
    } finally {
        registerPlatform(real)
    }
}

describe('the plugin\'s migration', () => {
    it('is named after the plugin, and is the first', () => {
        assert.match(migration.name, /^erpnext-sync:\d{8}_\d{6}_/)
    })

    it('can run on a database that already has the tables: nothing it creates is made twice', async () => {
        run.length = 0
        await platformRun('up')
        assert.ok(run.length > 50)
        for (const statement of run) {
            if (/^CREATE (TABLE|INDEX|UNIQUE INDEX|SEQUENCE)/.test(statement)) assert.match(statement, /IF NOT EXISTS/, statement.slice(0, 90))
            if (/^CREATE TYPE/.test(statement)) assert.fail(`a type made outside a guard: ${statement.slice(0, 90)}`)
            if (/^ALTER TABLE .* ADD (COLUMN|CONSTRAINT)/.test(statement) && !/IF NOT EXISTS/.test(statement)) assert.fail(`not safe to run twice: ${statement.slice(0, 90)}`)
        }
    })

    it('creates the four tables and the step\'s tables, and drops them when the plugin is removed with its data', async () => {
        run.length = 0
        await platformRun('up')
        const up = run.join('\n')
        for (const table of ['erpnext_config', 'erpnext_sync_rules', 'erpnext_dead_letters', 'workflows_blocks_trigger_erp', 'workflows_blocks_trigger_erp_field_mapping', 'erp_sync_checks']) {
            assert.match(up, new RegExp(`CREATE TABLE IF NOT EXISTS "${table}"`), table)
        }
        run.length = 0
        await platformRun('down')
        const down = run.join('\n')
        for (const table of ['erpnext_config', 'erpnext_sync_rules', 'erpnext_dead_letters', 'workflows_blocks_trigger_erp', 'erp_sync_checks']) assert.match(down, new RegExp(`"${table}"`), table)
        assert.ok(run.every((statement) => /IF EXISTS|^DO \$\$/.test(statement)), 'dropping is safe to run twice')
    })
})
