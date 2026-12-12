import '../support/installAtLoad'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { webhooksAction, webhooksScreen } from '../../src/screens/webhooks'

type Blocks = Array<Record<string, any>>
const blocksOf = async (context: never) => ((await webhooksScreen(context)) as { blocks: Blocks }).blocks

describe('the webhook panel', () => {
    it('asks for the document to be saved first, on a page that is not saved', async () => {
        const blocks = await blocksOf({ req: { payload: {} }, user: { id: 1 }, document: { collection: 'erpnext-sync-rules' } } as never)
        assert.ok(blocks.some((block) => block.type === 'alert' && /Save the document first/.test(block.text)))
        assert.ok(!blocks.some((block) => block.type === 'button'))
    })

    it('has nothing to say on a page that is neither a rule nor a connection', async () => {
        const blocks = await blocksOf({ req: { payload: {} }, user: { id: 1 }, document: { collection: 'pages', id: 1 } } as never)
        assert.ok(blocks.some((block) => block.type === 'alert'))
    })

    it('refuses to set up on a page that is not saved, in words the person can act on', async () => {
        await assert.rejects(webhooksAction({ req: { payload: {} }, user: { id: 1 }, action: 'webhooks-setup' } as never, {}), /Save the document first/)
    })

    it('draws the button, and says plainly when the site has no active rule', async () => {
        const payload = {
            logger: { error: () => {}, warn: () => {}, info: () => {} },
            findByID: async ({ collection }: { collection: string }) => (collection === 'sites' ? { slug: 'avril' } : { id: 3, site: 7 }),
            find: async ({ collection }: { collection: string }) => {
                if (collection === 'erpnext-sync-rules' || collection === 'erpnext-config') return { docs: [], totalDocs: 0 }
                throw new Error(`unexpected ${collection}`)
            },
        }
        const blocks = await blocksOf({ req: { payload }, user: { id: 1 }, document: { collection: 'erpnext-config', id: 3 } } as never)
        assert.equal(blocks.find((block) => block.type === 'button')!.action.action, 'webhooks-setup')
        assert.ok(blocks.some((block) => /no active sync rule/.test(block.text ?? '')))
    })
})
