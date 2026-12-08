import { swaggerUI } from '@hono/swagger-ui';
import { OpenAPIHono } from '@hono/zod-openapi';
import { cors } from 'hono/cors';
import { registerAgentRoutes } from './routes/agent';
import { registerApprovalRoutes } from './routes/approvals';
import { registerDemoRoutes } from './routes/demo';
import { registerProposalRoutes } from './routes/proposals';
import { registerSiteRoutes } from './routes/site';
import type { StateStore } from './storage/store';
import type { AppEnv } from './types';

export function createApp(storeOverride?: StateStore): OpenAPIHono<AppEnv> {
  const app = new OpenAPIHono<AppEnv>({
    defaultHook: (result, c) => {
      if (!result.success) {
        return c.json(
          {
            error: 'VALIDATION_ERROR' as const,
            message: 'Request payload failed schema validation.',
            issues: result.error.issues,
          },
          400,
        );
      }
    },
  });

  app.use(
    '/api/*',
    cors({
      origin: '*',
      allowHeaders: ['Content-Type', 'X-Role'],
      allowMethods: ['GET', 'POST', 'OPTIONS'],
    }),
  );

  app.openAPIRegistry.registerComponent('securitySchemes', 'RoleHeader', {
    type: 'apiKey',
    in: 'header',
    name: 'X-Role',
    description: 'Actor role: ai_agent (read & draft only) | A1_crop_manager | A2_energy_manager',
  });

  registerSiteRoutes(app, storeOverride);
  registerProposalRoutes(app, storeOverride);
  registerApprovalRoutes(app, storeOverride);
  registerAgentRoutes(app);
  registerDemoRoutes(app, storeOverride);

  app.doc31('/openapi.json', {
    openapi: '3.1.0',
    info: {
      title: 'Greenhouse Edge Energy Adapter API',
      version: '1.0.0',
      description:
        'Standardized local execution boundary enforcing 15-minute site import caps, data provenance locks (measured vs simulated/assumed), and human-only approval gates.',
    },
    tags: [
      { name: 'Site & Grid', description: 'Live greenhouse telemetry (P1/P4/P7/P9) and A4 grid import cap' },
      { name: 'Proposals', description: 'Deterministic validation of draft P4 battery charge proposals' },
      { name: 'Approvals & Audit', description: 'Human-only sign-off gate (A1/A2) and immutable audit log' },
      { name: 'Agent / MCP', description: 'MCP-compatible tool manifest for external AI agents' },
      { name: 'Demo Control', description: 'Scenario preset switcher for live walkthroughs' },
    ],
  });

  app.get('/docs', swaggerUI({ url: '/openapi.json' }));

  return app;
}

const app = createApp();
export default app;
