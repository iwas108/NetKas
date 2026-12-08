import { z } from '@hono/zod-openapi';
import { GridEnvelopeSchema } from './grid';
import { ExecutionModeSchema, ScenarioIdSchema, SiteStateSchema } from './telemetry';

export const ActorRoleSchema = z.enum(['ai_agent', 'A1_crop_manager', 'A2_energy_manager']).openapi({
  example: 'ai_agent',
});

export const RoleHeaderParamSchema = z.object({
  'x-role': z.string().optional().openapi({
    description: 'Caller role: ai_agent | A1_crop_manager | A2_energy_manager',
    example: 'ai_agent',
  }),
});

export const ProposalInputSchema = z
  .object({
    asset_id: z.literal('P4').openapi({ example: 'P4' }),
    action: z.literal('CHARGE').openapi({ example: 'CHARGE' }),
    requested_kw: z.number().finite().min(0).max(2000).openapi({
      description: 'Target P4 battery charging setpoint in kW',
      example: 180,
    }),
    target_window: z.string().min(1).openapi({ example: '10:15–10:30' }),
    rationale: z.string().min(1).openapi({
      example: 'Post-congestion battery restart timer requesting 180 kW charge rate',
    }),
  })
  .openapi('ProposalInput');

export const VerdictStatusSchema = z.enum(['ALLOW_FOR_APPROVAL', 'TRIM_REQUIRED', 'BLOCKED']).openapi({
  example: 'TRIM_REQUIRED',
});

export const ApprovalStatusSchema = z
  .enum(['PENDING', 'APPROVED', 'HELD', 'ESCALATED', 'DRY_RUN_ACKED'])
  .openapi({ example: 'PENDING' });

export const RuleVerdictSchema = z
  .object({
    proposal_id: z.string().openapi({ example: 'prop_a1b2c3d4' }),
    status: VerdictStatusSchema,
    execution_mode: ExecutionModeSchema,
    dispatch_allowed: z.boolean().openapi({ example: true }),
    approved_max_kw: z.number().openapi({ example: 80 }),
    projected_site_kw: z.number().openapi({ example: 600 }),
    active_cap_kw: z.number().nullable().openapi({ example: 500 }),
    reason_codes: z.array(z.string()).openapi({ example: ['IMPORT_CAP_EXCEEDED', 'TRIMMED_TO_HEADROOM'] }),
    plain_summary: z.string().openapi({
      example:
        'Protected crop heat and base loads (420 kW) plus 180 kW battery restart would reach 600 kW, exceeding the 500 kW cap. Trimmed to safe rate 80 kW for A2 approval.',
    }),
    suggested_escalation: z.string().nullable().openapi({ example: null }),
  })
  .openapi('RuleVerdict');

export const StoredProposalSchema = RuleVerdictSchema.extend({
  scenario_id: ScenarioIdSchema,
  request: ProposalInputSchema,
  submitted_by: ActorRoleSchema,
  created_at: z.string().openapi({ format: 'date-time', example: '2026-12-08T10:16:05.000Z' }),
  approval_status: ApprovalStatusSchema,
  decision_by: ActorRoleSchema.nullable(),
  decision_at: z.string().nullable().openapi({ format: 'date-time', example: null }),
  decision_note: z.string().nullable(),
  dispatched_kw: z.number().nullable(),
}).openapi('StoredProposal');

export const ProposalListResponseSchema = z
  .object({
    scenario_id: ScenarioIdSchema,
    count: z.number().openapi({ example: 1 }),
    proposals: z.array(StoredProposalSchema),
  })
  .openapi('ProposalListResponse');

export const ApprovalDecisionSchema = z
  .enum(['APPROVE', 'HOLD', 'ESCALATE', 'DRY_RUN_ACK'])
  .openapi({ example: 'APPROVE' });

export const ApprovalInputSchema = z
  .object({
    decision: ApprovalDecisionSchema,
    note: z.string().max(500).optional().openapi({ example: 'Approved trimmed 80 kW rate for P4' }),
  })
  .openapi('ApprovalInput');

export const ApprovalResponseSchema = z
  .object({
    proposal_id: z.string().openapi({ example: 'prop_a1b2c3d4' }),
    decision: ApprovalDecisionSchema,
    approval_status: ApprovalStatusSchema,
    actor_role: ActorRoleSchema,
    dispatched_kw: z.number().openapi({ example: 80 }),
    site_net_import_kw: z.number().openapi({ example: 500 }),
    execution_mode: ExecutionModeSchema,
    message: z.string().openapi({ example: 'Human sign-off recorded; P4 dispatched at 80 kW.' }),
    recorded_at: z.string().openapi({ format: 'date-time', example: '2026-12-08T10:16:12.000Z' }),
  })
  .openapi('ApprovalResponse');

export const AuditEventTypeSchema = z.enum([
  'SCENARIO_SWITCHED',
  'PROPOSAL_VALIDATED',
  'SIMULATION_LOCK_TRIGGERED',
  'AI_APPROVAL_BLOCKED',
  'DISPATCH_LOCKED_ATTEMPT',
  'HUMAN_APPROVED',
  'HUMAN_HELD',
  'HUMAN_ESCALATED',
  'HUMAN_DRY_RUN_ACK',
]);

export const AuditEntrySchema = z
  .object({
    id: z.string().openapi({ example: 'aud_9f8e7d6c' }),
    timestamp: z.string().openapi({ format: 'date-time', example: '2026-12-08T10:16:12.000Z' }),
    event_type: AuditEventTypeSchema,
    actor_role: z.string().openapi({ example: 'A2_energy_manager' }),
    scenario_id: ScenarioIdSchema,
    proposal_id: z.string().nullable().openapi({ example: 'prop_a1b2c3d4' }),
    http_status: z.number().openapi({ example: 200 }),
    summary: z.string().openapi({ example: 'A2_energy_manager approved P4 charge at 80 kW.' }),
    reason_codes: z.array(z.string()),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .openapi('AuditEntry');

export const AuditLogResponseSchema = z
  .object({
    count: z.number().openapi({ example: 3 }),
    entries: z.array(AuditEntrySchema),
  })
  .openapi('AuditLogResponse');

export const ValidationErrorSchema = z
  .object({
    error: z.literal('VALIDATION_ERROR'),
    message: z.string(),
    issues: z.array(z.unknown()),
  })
  .openapi('ValidationError');

export const UnauthorizedErrorSchema = z
  .object({
    error: z.literal('MISSING_OR_INVALID_ROLE'),
    message: z.string(),
    allowed_roles: z.array(ActorRoleSchema),
  })
  .openapi('UnauthorizedError');

export const ForbiddenErrorSchema = z
  .object({
    error: z.literal('HUMAN_APPROVAL_REQUIRED'),
    message: z.string().openapi({
      example:
        'AI agents can only read state and draft proposals. Human sign-off (A1/A2) is required to dispatch.',
    }),
  })
  .openapi('ForbiddenError');

export const NotFoundErrorSchema = z
  .object({
    error: z.literal('PROPOSAL_NOT_FOUND'),
    message: z.string(),
  })
  .openapi('NotFoundError');

export const ConflictErrorSchema = z
  .object({
    error: z.enum([
      'DISPATCH_LOCKED',
      'PROPOSAL_ALREADY_DECIDED',
      'SCENARIO_CHANGED',
      'DRY_RUN_ONLY_IN_SIMULATION',
    ]),
    message: z.string(),
    reason_codes: z.array(z.string()),
    execution_mode: ExecutionModeSchema.optional(),
    proposal_id: z.string().optional(),
  })
  .openapi('ConflictError');

export const DemoScenarioInputSchema = z
  .object({
    scenario_id: ScenarioIdSchema,
    reset_audit: z.boolean().optional().openapi({ example: false }),
  })
  .openapi('DemoScenarioInput');

export const DemoScenarioResponseSchema = z
  .object({
    scenario_id: ScenarioIdSchema,
    description: z.string(),
    site_state: SiteStateSchema,
    grid_envelope: GridEnvelopeSchema,
    sample_proposal: ProposalInputSchema,
  })
  .openapi('DemoScenarioResponse');

export const AgentToolEntrySchema = z.object({
  name: z.string(),
  category: z.enum(['read_only', 'draft', 'hardware_write', 'human_gate']),
  status: z.enum(['available', 'unavailable']),
  method: z.enum(['GET', 'POST']),
  endpoint: z.string(),
  description: z.string(),
  reason: z.string().optional(),
  inputSchema: z.record(z.string(), z.unknown()).optional(),
});

export const AgentToolsManifestSchema = z
  .object({
    protocol: z.literal('mcp-tool-manifest/v1'),
    server_name: z.string(),
    version: z.string(),
    role_required: z.literal('ai_agent'),
    guardrails: z.array(z.string()),
    tools: z.array(AgentToolEntrySchema),
  })
  .openapi('AgentToolsManifest');

export type ProposalInput = z.infer<typeof ProposalInputSchema>;
export type VerdictStatus = z.infer<typeof VerdictStatusSchema>;
export type ApprovalStatus = z.infer<typeof ApprovalStatusSchema>;
export type RuleVerdict = z.infer<typeof RuleVerdictSchema>;
export type StoredProposal = z.infer<typeof StoredProposalSchema>;
export type ApprovalDecision = z.infer<typeof ApprovalDecisionSchema>;
export type ApprovalInput = z.infer<typeof ApprovalInputSchema>;
export type ApprovalResponse = z.infer<typeof ApprovalResponseSchema>;
export type AuditEventType = z.infer<typeof AuditEventTypeSchema>;
export type AuditEntry = z.infer<typeof AuditEntrySchema>;
export type AgentToolsManifest = z.infer<typeof AgentToolsManifestSchema>;
