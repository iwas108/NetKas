import { createRoute, OpenAPIHono } from '@hono/zod-openapi';
import { deriveExecutionMode } from '../engine/rules';
import { GridEnvelopeSchema } from '../schemas/grid';
import { SiteStateSchema } from '../schemas/telemetry';
import { resolveStore } from '../storage/kvStore';
import type { StateStore } from '../storage/store';
import type { AppEnv } from '../types';

const getSiteStateRoute = createRoute({
  method: 'get',
  path: '/api/v1/site/state',
  tags: ['Site & Grid'],
  summary: 'Get live greenhouse site telemetry & provenance',
  description:
    'Returns current P1 (crop heating), P7 (base lights/pumps), P4 (battery), and P9 (net site meter) readings with timestamps, staleness flags, and data_origin.',
  responses: {
    200: {
      description: 'Current greenhouse site state',
      content: {
        'application/json': {
          schema: SiteStateSchema,
        },
      },
    },
  },
});

const getGridEnvelopeRoute = createRoute({
  method: 'get',
  path: '/api/v1/grid/envelope',
  tags: ['Site & Grid'],
  summary: 'Get active 15-minute grid import cap envelope',
  description:
    'Returns the active 15-minute grid import cap, site contract limit (650 kW), CSP source (A4), data_origin, and missing/expired status.',
  responses: {
    200: {
      description: 'Active 15-minute grid envelope',
      content: {
        'application/json': {
          schema: GridEnvelopeSchema,
        },
      },
    },
  },
});

export function registerSiteRoutes(app: OpenAPIHono<AppEnv>, storeOverride?: StateStore): void {
  app.openapi(getSiteStateRoute, async (c) => {
    const store = resolveStore(c.env?.GREENHOUSE_KV, storeOverride);
    const state = await store.getState();
    const { execution_mode } = deriveExecutionMode(state.site, state.envelope);
    const response = {
      ...state.site,
      execution_mode,
      storage_backend: store.backend,
    };
    return c.json(response, 200);
  });

  app.openapi(getGridEnvelopeRoute, async (c) => {
    const store = resolveStore(c.env?.GREENHOUSE_KV, storeOverride);
    const state = await store.getState();
    return c.json(state.envelope, 200);
  });
}
