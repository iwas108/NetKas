import { createRoute, OpenAPIHono } from '@hono/zod-openapi';
import { AgentToolsManifestSchema } from '../schemas/decisions';
import type { AppEnv } from '../types';

const getAgentToolsRoute = createRoute({
  method: 'get',
  path: '/api/v1/agent/tools',
  tags: ['Agent / MCP'],
  summary: 'MCP-compatible tool manifest for external AI agents',
  description:
    'Lists the exact read-only and draft tools exposed to AI agents (e.g., KasFlex MCP) and explicitly marks human-approval / hardware-write tools as unavailable.',
  responses: {
    200: {
      description: 'MCP tool manifest',
      content: {
        'application/json': {
          schema: AgentToolsManifestSchema,
        },
      },
    },
  },
});

export function registerAgentRoutes(app: OpenAPIHono<AppEnv>): void {
  app.openapi(getAgentToolsRoute, (c) => {
    return c.json(
      {
        protocol: 'mcp-tool-manifest/v1' as const,
        server_name: 'greenhouse-edge-energy-adapter',
        version: '1.0.0',
        role_required: 'ai_agent' as const,
        guardrails: [
          'Deterministic TypeScript rule engine enforces all 15-minute import caps, freshness SLAs, and data_origin locks.',
          'AI agents may read telemetry/envelopes and submit draft proposals for validation, but receive 403 Forbidden on approvals.',
          'Simulated or assumed telemetry forces SIMULATION_ONLY with dispatch_allowed: false.',
        ],
        tools: [
          {
            name: 'read_site_state',
            category: 'read_only' as const,
            status: 'available' as const,
            method: 'GET' as const,
            endpoint: '/api/v1/site/state',
            description:
              'Read live P1, P7, P4, and P9 telemetry blocks with freshness and data_origin metadata.',
          },
          {
            name: 'read_grid_envelope',
            category: 'read_only' as const,
            status: 'available' as const,
            method: 'GET' as const,
            endpoint: '/api/v1/grid/envelope',
            description:
              'Read active 15-minute A4 import cap, site contract limit (650 kW), and cap validity flags.',
          },
          {
            name: 'validate_draft_proposal',
            category: 'draft' as const,
            status: 'available' as const,
            method: 'POST' as const,
            endpoint: '/api/v1/proposals/validate',
            description:
              'Submit a draft P4 charging proposal for deterministic rule validation and human review.',
            inputSchema: {
              type: 'object',
              required: ['asset_id', 'action', 'requested_kw', 'target_window', 'rationale'],
              properties: {
                asset_id: { type: 'string', enum: ['P4'] },
                action: { type: 'string', enum: ['CHARGE'] },
                requested_kw: { type: 'number', minimum: 0, maximum: 2000 },
                target_window: { type: 'string' },
                rationale: { type: 'string' },
              },
            },
          },
          {
            name: 'read_audit_log',
            category: 'read_only' as const,
            status: 'available' as const,
            method: 'GET' as const,
            endpoint: '/api/v1/audit-log',
            description:
              'Read chronological audit trail of validations, blocked AI attempts, simulation locks, and human sign-offs.',
          },
          {
            name: 'approve_proposal',
            category: 'human_gate' as const,
            status: 'unavailable' as const,
            method: 'POST' as const,
            endpoint: '/api/v1/approvals/{proposal_id}',
            description: 'Human-only approval gate (A1_crop_manager / A2_energy_manager).',
            reason: 'HUMAN_APPROVAL_REQUIRED',
          },
          {
            name: 'write_plc_setpoint',
            category: 'hardware_write' as const,
            status: 'unavailable' as const,
            method: 'POST' as const,
            endpoint: '/internal/plc/setpoint',
            description: 'Direct equipment PLC setpoint write.',
            reason: 'DIRECT_HARDWARE_WRITE_FORBIDDEN',
          },
        ],
      },
      200,
    );
  });
}
