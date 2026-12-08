import { createRoute, OpenAPIHono } from '@hono/zod-openapi';
import { evaluateProposal } from '../engine/rules';
import { getRoleFromContext, makeAuditId, makeProposalId, VALID_ROLES } from '../middleware/auth';
import {
  ProposalInputSchema,
  ProposalListResponseSchema,
  RoleHeaderParamSchema,
  RuleVerdictSchema,
  StoredProposal,
  UnauthorizedErrorSchema,
  ValidationErrorSchema,
} from '../schemas/decisions';
import { resolveStore } from '../storage/kvStore';
import type { StateStore } from '../storage/store';
import type { AppEnv } from '../types';

const MAX_STORED_PROPOSALS = 50;

const validateProposalRoute = createRoute({
  method: 'post',
  path: '/api/v1/proposals/validate',
  tags: ['Proposals'],
  summary: 'Validate a draft P4 charge proposal against deterministic rules',
  description:
    'Allowed roles: ai_agent, A1_crop_manager, A2_energy_manager. Runs pure deterministic cap, freshness, and data_origin rules and stores the draft proposal.',
  security: [{ RoleHeader: [] }],
  request: {
    headers: RoleHeaderParamSchema,
    body: {
      required: true,
      content: {
        'application/json': {
          schema: ProposalInputSchema,
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Deterministic rule verdict for the submitted draft proposal',
      content: {
        'application/json': {
          schema: RuleVerdictSchema,
        },
      },
    },
    400: {
      description: 'Invalid proposal payload',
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
  },
});

const listProposalsRoute = createRoute({
  method: 'get',
  path: '/api/v1/proposals',
  tags: ['Proposals'],
  summary: 'List draft and decided proposals for the active scenario',
  responses: {
    200: {
      description: 'Proposals for the active scenario (newest first)',
      content: {
        'application/json': {
          schema: ProposalListResponseSchema,
        },
      },
    },
  },
});

export function registerProposalRoutes(
  app: OpenAPIHono<AppEnv>,
  storeOverride?: StateStore,
): void {
  app.openapi(validateProposalRoute, async (c) => {
    const role = getRoleFromContext(c);
    if (!role) {
      return c.json(
        {
          error: 'MISSING_OR_INVALID_ROLE' as const,
          message:
            'Provide a valid X-Role header: ai_agent, A1_crop_manager, or A2_energy_manager.',
          allowed_roles: [...VALID_ROLES],
        },
        401,
      );
    }

    const input = c.req.valid('json');
    const store = resolveStore(c.env?.GREENHOUSE_KV, storeOverride);
    const state = await store.getState();

    const proposalId = makeProposalId();
    const verdict = evaluateProposal(state.site, state.envelope, input, proposalId);
    const nowIso = new Date().toISOString();

    const stored: StoredProposal = {
      ...verdict,
      scenario_id: state.site.scenario_id,
      request: input,
      submitted_by: role,
      created_at: nowIso,
      approval_status: 'PENDING',
      decision_by: null,
      decision_at: null,
      decision_note: null,
      dispatched_kw: null,
    };

    const nextProposals = [stored, ...state.proposals].slice(0, MAX_STORED_PROPOSALS);
    await store.saveState({
      ...state,
      proposals: nextProposals,
    });

    await store.addAudit({
      id: makeAuditId(),
      timestamp: nowIso,
      event_type: 'PROPOSAL_VALIDATED',
      actor_role: role,
      scenario_id: state.site.scenario_id,
      proposal_id: proposalId,
      http_status: 200,
      summary: `Validated ${input.asset_id} ${input.action} ${input.requested_kw} kW → ${verdict.status} (approved_max_kw: ${verdict.approved_max_kw} kW, dispatch_allowed: ${verdict.dispatch_allowed}).`,
      reason_codes: verdict.reason_codes,
      metadata: {
        requested_kw: input.requested_kw,
        approved_max_kw: verdict.approved_max_kw,
        execution_mode: verdict.execution_mode,
      },
    });

    if (verdict.execution_mode === 'SIMULATION_ONLY') {
      await store.addAudit({
        id: makeAuditId(),
        timestamp: new Date().toISOString(),
        event_type: 'SIMULATION_LOCK_TRIGGERED',
        actor_role: role,
        scenario_id: state.site.scenario_id,
        proposal_id: proposalId,
        http_status: 200,
        summary: `SIMULATION_ONLY lock engaged for ${proposalId}: non-measured inputs prevent real hardware dispatch.`,
        reason_codes: verdict.reason_codes,
      });
    }

    return c.json(verdict, 200);
  });

  app.openapi(listProposalsRoute, async (c) => {
    const store = resolveStore(c.env?.GREENHOUSE_KV, storeOverride);
    const state = await store.getState();
    return c.json(
      {
        scenario_id: state.site.scenario_id,
        count: state.proposals.length,
        proposals: state.proposals,
      },
      200,
    );
  });
}
