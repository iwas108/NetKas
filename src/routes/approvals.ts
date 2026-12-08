import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import { computeUncontrolledBaseKw, roundKw } from '../engine/rules';
import {
  getRoleFromContext,
  isHumanRole,
  makeAuditId,
  VALID_ROLES,
} from '../middleware/auth';
import {
  ApprovalInputSchema,
  ApprovalResponseSchema,
  AuditLogResponseSchema,
  ConflictErrorSchema,
  ForbiddenErrorSchema,
  NotFoundErrorSchema,
  RoleHeaderParamSchema,
  UnauthorizedErrorSchema,
  ValidationErrorSchema,
} from '../schemas/decisions';
import { resolveStore } from '../storage/kvStore';
import type { StateStore } from '../storage/store';
import type { AppEnv } from '../types';

const ApprovalPathParamSchema = z.object({
  proposal_id: z.string().min(1).openapi({
    param: { name: 'proposal_id', in: 'path' },
    example: 'prop_a1b2c3d4',
  }),
});

const AuditQuerySchema = z.object({
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(200)
    .optional()
    .openapi({
      param: { name: 'limit', in: 'query' },
      example: 50,
    }),
  order: z
    .enum(['desc', 'asc'])
    .optional()
    .openapi({
      param: { name: 'order', in: 'query' },
      example: 'desc',
    }),
});

const approveProposalRoute = createRoute({
  method: 'post',
  path: '/api/v1/approvals/{proposal_id}',
  tags: ['Approvals & Audit'],
  summary: 'Human-only approval, hold, escalation, or simulation dry-run ack',
  description:
    'ONLY A1_crop_manager or A2_energy_manager may call this endpoint. ai_agent receives 403 Forbidden. APPROVE on dispatch_allowed: false returns 409 DISPATCH_LOCKED. DRY_RUN_ACK is allowed only in SIMULATION_ONLY on non-blocked proposals.',
  security: [{ RoleHeader: [] }],
  request: {
    headers: RoleHeaderParamSchema,
    params: ApprovalPathParamSchema,
    body: {
      required: true,
      content: {
        'application/json': {
          schema: ApprovalInputSchema,
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Human decision recorded',
      content: {
        'application/json': {
          schema: ApprovalResponseSchema,
        },
      },
    },
    400: {
      description: 'Invalid approval payload',
      content: {
        'application/json': {
          schema: ValidationErrorSchema,
        },
      },
    },
    401: {
      description: 'Missing or invalid X-Role header',
      content: {
        'application/json': {
          schema: UnauthorizedErrorSchema,
        },
      },
    },
    403: {
      description: 'AI agent blocked from approving or dispatching',
      content: {
        'application/json': {
          schema: ForbiddenErrorSchema,
        },
      },
    },
    404: {
      description: 'Proposal not found',
      content: {
        'application/json': {
          schema: NotFoundErrorSchema,
        },
      },
    },
    409: {
      description: 'Dispatch locked or proposal state conflict',
      content: {
        'application/json': {
          schema: ConflictErrorSchema,
        },
      },
    },
  },
});

const getAuditLogRoute = createRoute({
  method: 'get',
  path: '/api/v1/audit-log',
  tags: ['Approvals & Audit'],
  summary: 'Get chronological audit trail of validations, blocks, locks, and approvals',
  request: {
    query: AuditQuerySchema,
  },
  responses: {
    200: {
      description: 'Audit log entries',
      content: {
        'application/json': {
          schema: AuditLogResponseSchema,
        },
      },
    },
  },
});

export function registerApprovalRoutes(
  app: OpenAPIHono<AppEnv>,
  storeOverride?: StateStore,
): void {
  app.openapi(approveProposalRoute, async (c) => {
    const store = resolveStore(c.env?.GREENHOUSE_KV, storeOverride);
    const { proposal_id } = c.req.valid('param');
    const role = getRoleFromContext(c);

    if (role === 'ai_agent') {
      const currentState = await store.getState();
      await store.addAudit({
        id: makeAuditId(),
        timestamp: new Date().toISOString(),
        event_type: 'AI_APPROVAL_BLOCKED',
        actor_role: 'ai_agent',
        scenario_id: currentState.site.scenario_id,
        proposal_id,
        http_status: 403,
        summary: `Blocked AI agent auto-approval attempt on ${proposal_id} (403 HUMAN_APPROVAL_REQUIRED).`,
        reason_codes: ['HUMAN_APPROVAL_REQUIRED'],
      });
      return c.json(
        {
          error: 'HUMAN_APPROVAL_REQUIRED' as const,
          message:
            'AI agents can only read state and draft proposals. Human sign-off (A1/A2) is required to dispatch.',
        },
        403,
      );
    }

    if (!role || !isHumanRole(role)) {
      return c.json(
        {
          error: 'MISSING_OR_INVALID_ROLE' as const,
          message:
            'Human approver X-Role header required: A1_crop_manager or A2_energy_manager.',
          allowed_roles: [...VALID_ROLES],
        },
        401,
      );
    }

    const { decision, note } = c.req.valid('json');
    const state = await store.getState();
    const idx = state.proposals.findIndex((p) => p.proposal_id === proposal_id);

    if (idx === -1) {
      return c.json(
        {
          error: 'PROPOSAL_NOT_FOUND' as const,
          message: `No proposal found with id '${proposal_id}'.`,
        },
        404,
      );
    }

    const proposal = state.proposals[idx];

    if (proposal.scenario_id !== state.site.scenario_id) {
      return c.json(
        {
          error: 'SCENARIO_CHANGED' as const,
          message: `Proposal ${proposal_id} belongs to scenario '${proposal.scenario_id}', not active '${state.site.scenario_id}'.`,
          reason_codes: ['SCENARIO_CHANGED'],
          execution_mode: proposal.execution_mode,
          proposal_id,
        },
        409,
      );
    }

    if (proposal.approval_status !== 'PENDING') {
      return c.json(
        {
          error: 'PROPOSAL_ALREADY_DECIDED' as const,
          message: `Proposal ${proposal_id} already has status '${proposal.approval_status}'.`,
          reason_codes: ['PROPOSAL_ALREADY_DECIDED'],
          execution_mode: proposal.execution_mode,
          proposal_id,
        },
        409,
      );
    }

    const nowIso = new Date().toISOString();

    if (decision === 'APPROVE') {
      if (!proposal.dispatch_allowed) {
        await store.addAudit({
          id: makeAuditId(),
          timestamp: nowIso,
          event_type: 'DISPATCH_LOCKED_ATTEMPT',
          actor_role: role,
          scenario_id: state.site.scenario_id,
          proposal_id,
          http_status: 409,
          summary: `Blocked dispatch approval by ${role} on ${proposal_id} (${proposal.reason_codes.join(', ')}).`,
          reason_codes: proposal.reason_codes,
          metadata: { execution_mode: proposal.execution_mode },
        });
        return c.json(
          {
            error: 'DISPATCH_LOCKED' as const,
            message:
              'Hardware dispatch is locked because telemetry/cap data is simulated, assumed, stale, or missing.',
            reason_codes: proposal.reason_codes,
            execution_mode: proposal.execution_mode,
            proposal_id,
          },
          409,
        );
      }

      const baseKw = computeUncontrolledBaseKw(state.site);
      const dispatchedKw = proposal.approved_max_kw;
      const newNetImportKw = roundKw(baseKw + dispatchedKw);

      const updatedSite = {
        ...state.site,
        updated_at: nowIso,
        P4: {
          ...state.site.P4,
          value: dispatchedKw,
          current_charge_kw: {
            ...state.site.P4.current_charge_kw,
            value: dispatchedKw,
          },
        },
        P9: {
          ...state.site.P9,
          value: newNetImportKw,
        },
      };

      const updatedProposal = {
        ...proposal,
        approval_status: 'APPROVED' as const,
        decision_by: role,
        decision_at: nowIso,
        decision_note: note ?? null,
        dispatched_kw: dispatchedKw,
      };

      const nextProposals = [...state.proposals];
      nextProposals[idx] = updatedProposal;
      await store.saveState({
        ...state,
        site: updatedSite,
        proposals: nextProposals,
      });

      const message = `${role} approved P4 charge at ${dispatchedKw} kW (net site import ${newNetImportKw} kW).`;
      await store.addAudit({
        id: makeAuditId(),
        timestamp: nowIso,
        event_type: 'HUMAN_APPROVED',
        actor_role: role,
        scenario_id: state.site.scenario_id,
        proposal_id,
        http_status: 200,
        summary: message,
        reason_codes: proposal.reason_codes,
        metadata: { dispatched_kw: dispatchedKw, site_net_import_kw: newNetImportKw },
      });

      return c.json(
        {
          proposal_id,
          decision,
          approval_status: 'APPROVED' as const,
          actor_role: role,
          dispatched_kw: dispatchedKw,
          site_net_import_kw: newNetImportKw,
          execution_mode: proposal.execution_mode,
          message,
          recorded_at: nowIso,
        },
        200,
      );
    }

    if (decision === 'DRY_RUN_ACK') {
      if (proposal.execution_mode !== 'SIMULATION_ONLY' || proposal.status === 'BLOCKED') {
        return c.json(
          {
            error: 'DRY_RUN_ONLY_IN_SIMULATION' as const,
            message:
              'DRY_RUN_ACK is only permitted in SIMULATION_ONLY mode on non-blocked proposals.',
            reason_codes: proposal.reason_codes,
            execution_mode: proposal.execution_mode,
            proposal_id,
          },
          409,
        );
      }

      const updatedProposal = {
        ...proposal,
        approval_status: 'DRY_RUN_ACKED' as const,
        decision_by: role,
        decision_at: nowIso,
        decision_note: note ?? null,
        dispatched_kw: 0,
      };
      const nextProposals = [...state.proposals];
      nextProposals[idx] = updatedProposal;
      await store.saveState({
        ...state,
        proposals: nextProposals,
      });

      const message = `${role} logged non-dispatching DRY_RUN_ACK for ${proposal_id} (simulated ${proposal.approved_max_kw} kW feasible; hardware unchanged at ${state.site.P4.value} kW).`;
      await store.addAudit({
        id: makeAuditId(),
        timestamp: nowIso,
        event_type: 'HUMAN_DRY_RUN_ACK',
        actor_role: role,
        scenario_id: state.site.scenario_id,
        proposal_id,
        http_status: 200,
        summary: message,
        reason_codes: proposal.reason_codes,
      });

      return c.json(
        {
          proposal_id,
          decision,
          approval_status: 'DRY_RUN_ACKED' as const,
          actor_role: role,
          dispatched_kw: 0,
          site_net_import_kw: state.site.P9.value,
          execution_mode: proposal.execution_mode,
          message,
          recorded_at: nowIso,
        },
        200,
      );
    }

    const isHold = decision === 'HOLD';
    const nextStatus = isHold ? ('HELD' as const) : ('ESCALATED' as const);
    const eventType = isHold ? ('HUMAN_HELD' as const) : ('HUMAN_ESCALATED' as const);

    const updatedProposal = {
      ...proposal,
      approval_status: nextStatus,
      decision_by: role,
      decision_at: nowIso,
      decision_note: note ?? null,
      dispatched_kw: 0,
    };
    const nextProposals = [...state.proposals];
    nextProposals[idx] = updatedProposal;
    await store.saveState({
      ...state,
      proposals: nextProposals,
    });

    const message = isHold
      ? `${role} placed ${proposal_id} on HOLD (P4 remains at ${state.site.P4.value} kW).`
      : `${role} ESCALATED ${proposal_id} to A4 Congestion Provider / operator review.${note ? ` Note: ${note}` : ''}`;

    await store.addAudit({
      id: makeAuditId(),
      timestamp: nowIso,
      event_type: eventType,
      actor_role: role,
      scenario_id: state.site.scenario_id,
      proposal_id,
      http_status: 200,
      summary: message,
      reason_codes: proposal.reason_codes,
    });

    return c.json(
      {
        proposal_id,
        decision,
        approval_status: nextStatus,
        actor_role: role,
        dispatched_kw: 0,
        site_net_import_kw: state.site.P9.value,
        execution_mode: proposal.execution_mode,
        message,
        recorded_at: nowIso,
      },
      200,
    );
  });

  app.openapi(getAuditLogRoute, async (c) => {
    const { limit = 50, order = 'desc' } = c.req.valid('query');
    const store = resolveStore(c.env?.GREENHOUSE_KV, storeOverride);
    const entries = await store.getAudit(limit);
    const ordered = order === 'asc' ? [...entries].reverse() : entries;
    return c.json(
      {
        count: ordered.length,
        entries: ordered,
      },
      200,
    );
  });
}
