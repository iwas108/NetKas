import { createRoute, OpenAPIHono } from '@hono/zod-openapi';
import { buildPreset } from '../engine/presets';
import { getRoleFromContext, makeAuditId } from '../middleware/auth';
import {
  DemoScenarioInputSchema,
  DemoScenarioResponseSchema,
  ValidationErrorSchema,
} from '../schemas/decisions';
import { resolveStore } from '../storage/kvStore';
import type { StateStore } from '../storage/store';
import type { AppEnv } from '../types';

const switchScenarioRoute = createRoute({
  method: 'post',
  path: '/api/v1/demo/scenario',
  tags: ['Demo Control'],
  summary: 'Switch active greenhouse demo preset',
  description:
    'Resets the active site state and grid envelope to one of the 4 deterministic demo presets and logs the switch.',
  request: {
    body: {
      required: true,
      content: {
        'application/json': {
          schema: DemoScenarioInputSchema,
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Active scenario switched and state reset',
      content: {
        'application/json': {
          schema: DemoScenarioResponseSchema,
        },
      },
    },
    400: {
      description: 'Invalid scenario_id',
      content: {
        'application/json': {
          schema: ValidationErrorSchema,
        },
      },
    },
  },
});

export function registerDemoRoutes(app: OpenAPIHono<AppEnv>, storeOverride?: StateStore): void {
  app.openapi(switchScenarioRoute, async (c) => {
    const { scenario_id, reset_audit } = c.req.valid('json');
    const store = resolveStore(c.env?.GREENHOUSE_KV, storeOverride);
    const preset = buildPreset(scenario_id, store.backend);

    if (reset_audit) {
      await store.clearAudit();
    }

    await store.saveState({
      site: preset.site,
      envelope: preset.envelope,
      proposals: [],
    });

    const actor = getRoleFromContext(c) ?? 'demo_presenter';
    await store.addAudit({
      id: makeAuditId(),
      timestamp: new Date().toISOString(),
      event_type: 'SCENARIO_SWITCHED',
      actor_role: actor,
      scenario_id,
      proposal_id: null,
      http_status: 200,
      summary: `Switched active scenario to ${scenario_id} (${preset.site.execution_mode}).`,
      reason_codes: [],
    });

    return c.json(
      {
        scenario_id,
        description: preset.description,
        site_state: preset.site,
        grid_envelope: preset.envelope,
        sample_proposal: preset.sample_proposal,
      },
      200,
    );
  });
}
