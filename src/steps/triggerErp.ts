import type { WorkflowStepContext, WorkflowStepDefinition, WorkflowStepResult } from 'opscms-sdk'
import type { Field } from 'payload'

import { erpAddNoteHandler, isAddNoteStep } from '../actions/addNote'
import { erpDeleteHandler, erpGetHandler, erpPatchHandler, erpPostHandler } from '../actions/erpActions'

/**
 * The workflow step "Trigger ERP Action": one call to the site's ERPNext. The block's slug (`trigger_erp`) and its fields are the ones sites have saved, so
 * the workflows already built keep running.
 *
 * Its pickers are lists the platform draws from the plugin's options actions (src/options.ts): the document type, and the fields of that type.
 */

type Handler = (context: { payload: WorkflowStepContext['payload']; req?: WorkflowStepContext['req']; workflowContext: Record<string, unknown>; step: Record<string, unknown> }) => Promise<WorkflowStepResult>

const BY_VERB: Record<string, Handler> = {
    GET: erpGetHandler,
    POST: erpPostHandler,
    PUT: erpPatchHandler,
    DELETE: erpDeleteHandler,
}

/**
 * The step's field mapping as the handlers read it: a record of the ERPNext field to its value. The form stores it as a list of
 * `{ target_field, source_field }` pairs.
 */
export function fieldMappingToRecord(raw: unknown): Record<string, string> | null {
    if (!raw) return null
    if (Array.isArray(raw)) {
        const record: Record<string, string> = {}
        for (const pair of raw) {
            if (pair && typeof pair === 'object' && 'target_field' in pair && 'source_field' in pair) {
                record[String((pair as Record<string, unknown>).target_field)] = String((pair as Record<string, unknown>).source_field)
            }
        }
        return record
    }
    if (typeof raw === 'object') return raw as Record<string, string>
    return null
}

/** Runs the step: the call its action names, or the adding of a note when its field mapping asks for one. */
export async function runTriggerErp({ payload, req, workflowContext, step }: WorkflowStepContext): Promise<WorkflowStepResult> {
    const handler = isAddNoteStep({ blockType: 'trigger_erp', ...step }) ? erpAddNoteHandler : (BY_VERB[String(step.action ?? '').toUpperCase()] ?? erpPostHandler)
    return (handler as Handler)({
        payload,
        req,
        workflowContext,
        step: {
            action: 'trigger_erp',
            target_doctype: step.doctype || null,
            field_mapping: fieldMappingToRecord(step.field_mapping),
            result_key: step.result_key || null,
            erp_action: step.action || null,
            unique_by: step.unique_by || null,
        },
    })
}

const fields: Field[] = [
    {
        name: 'doctype',
        type: 'text',
        required: true,
        admin: {
            description: 'ERPNext DocType (e.g. Customer, Sales Order)',
            custom: { widget: { widget: 'remote-select', paged: true, options: { action: 'erp-doctypes' } } },
        },
    },
    {
        name: 'action',
        type: 'select',
        required: true,
        options: [
            { label: 'Read / Search (GET)', value: 'GET' },
            { label: 'Create (POST)', value: 'POST' },
            { label: 'Update (PUT)', value: 'PUT' },
            { label: 'Delete (DELETE)', value: 'DELETE' },
        ],
    },
    {
        name: 'result_key',
        type: 'text',
        defaultValue: 'erp',
        admin: {
            description:
                'Prefix for this step\'s output context keys (e.g. "erp" → {{erp_name}}, {{erp_result}}). Use a distinct prefix per step when a workflow calls ERPNext more than once, so a later step doesn\'t overwrite an earlier one\'s result.',
        },
    },
    {
        name: 'field_mapping',
        type: 'array',
        labels: { singular: 'Field Mapping', plural: 'Field Mappings' },
        admin: {
            description: 'For GET: use "filters" and "fields" as the field names (ERPNext filter/fields JSON, supports {{var}}). For POST/PUT: ERPNext field name → value.',
        },
        fields: [
            {
                name: 'target_field',
                type: 'text',
                required: true,
                admin: { custom: { widget: { widget: 'remote-select', options: { action: 'erp-doctype-fields', params: { doctype: { field: 'doctype' } } } } } },
            },
            {
                name: 'source_field',
                type: 'text',
                required: true,
                label: 'Source Value',
                admin: {
                    description: 'A field from the workflow\'s trigger collection, a literal value, or a variable from an earlier step (e.g. {{erp_name}}).',
                    custom: { widget: { widget: 'workflow-variable' } },
                },
            },
        ],
    },
    {
        name: 'unique_by',
        type: 'text',
        admin: {
            description:
                'Only used for Create (POST). ERPNext field name (from Field Mapping above, e.g. "email") to check for an existing record before creating — prevents duplicate ERPNext records if this step runs twice for the same input (a double-submitted form, or a job-queue retry after a partial failure). Leave empty to always create.',
            condition: (_data: unknown, siblingData: { action?: string } | undefined) => siblingData?.action === 'POST',
        },
    },
]

export const triggerErpStep: WorkflowStepDefinition = {
    blockType: 'trigger_erp',
    label: 'Trigger ERP Action',
    fields,
    handler: runTriggerErp,
}
