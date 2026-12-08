import { describe, expect, it } from 'vitest';
import { createApp } from '../src/index';
import { createInMemoryStore, KvStateStore } from '../src/storage/kvStore';

function assertProvenance(block: Record<string, unknown>) {
  expect(block).toHaveProperty('value');
  expect(block).toHaveProperty('unit');
  expect(block).toHaveProperty('timestamp');
  expect(block).toHaveProperty('valid_until');
  expect(block).toHaveProperty('source');
  expect(block).toHaveProperty('is_stale');
  expect(['measured', 'simulated', 'assumed']).toContain(block.data_origin);
}

describe('Greenhouse Edge Energy Adapter API', () => {
  it('serves OpenAPI 3.1.0 spec and Swagger UI /docs', async () => {
    const app = createApp(createInMemoryStore());

    const specRes = await app.request('/openapi.json');
    expect(specRes.status).toBe(200);
    const spec = (await specRes.json()) as { openapi: string; paths: Record<string, unknown> };
    expect(spec.openapi).toBe('3.1.0');

    const paths = Object.keys(spec.paths);
    expect(paths).toEqual(
      expect.arrayContaining([
        '/api/v1/site/state',
        '/api/v1/grid/envelope',
        '/api/v1/proposals/validate',
        '/api/v1/proposals',
        '/api/v1/approvals/{proposal_id}',
        '/api/v1/audit-log',
        '/api/v1/agent/tools',
        '/api/v1/demo/scenario',
      ]),
    );

    const docsRes = await app.request('/docs');
    expect(docsRes.status).toBe(200);
    const html = await docsRes.text();
    expect(html.toLowerCase()).toContain('swagger');
  });

  it('returns site state and grid envelope with full provenance metadata', async () => {
    const app = createApp(createInMemoryStore());

    const siteRes = await app.request('/api/v1/site/state');
    expect(siteRes.status).toBe(200);
    const site = (await siteRes.json()) as Record<string, Record<string, unknown>>;
    assertProvenance(site.P1);
    assertProvenance(site.P7);
    assertProvenance(site.P4);
    assertProvenance(site.P9);

    const envRes = await app.request('/api/v1/grid/envelope');
    expect(envRes.status).toBe(200);
    const env = (await envRes.json()) as Record<string, unknown>;
    assertProvenance(env);
    expect(env.site_contract_limit_kw).toBe(650);
  });

  it('enforces X-Role on proposal validation and blocks ai_agent approvals with 403', async () => {
    const app = createApp(createInMemoryStore());

    const noRoleRes = await app.request('/api/v1/proposals/validate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        asset_id: 'P4',
        action: 'CHARGE',
        requested_kw: 180,
        target_window: '10:15–10:30',
        rationale: 'Test missing role',
      }),
    });
    expect(noRoleRes.status).toBe(401);

    const badPayloadRes = await app.request('/api/v1/proposals/validate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Role': 'ai_agent' },
      body: JSON.stringify({
        asset_id: 'P4',
        action: 'CHARGE',
        requested_kw: -50,
        target_window: '10:15–10:30',
        rationale: 'Negative kw should fail',
      }),
    });
    expect(badPayloadRes.status).toBe(400);

    const validateRes = await app.request('/api/v1/proposals/validate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Role': 'ai_agent' },
      body: JSON.stringify({
        asset_id: 'P4',
        action: 'CHARGE',
        requested_kw: 180,
        target_window: '10:15–10:30',
        rationale: 'Restart battery after congestion window',
      }),
    });
    expect(validateRes.status).toBe(200);
    const verdict = (await validateRes.json()) as {
      proposal_id: string;
      status: string;
      approved_max_kw: number;
    };
    expect(verdict.status).toBe('TRIM_REQUIRED');
    expect(verdict.approved_max_kw).toBe(80);

    const listRes = await app.request('/api/v1/proposals');
    expect(listRes.status).toBe(200);
    const listData = (await listRes.json()) as { count: number };
    expect(listData.count).toBe(1);

    // AI auto-approve must return 403 Forbidden + exact JSON + audit log entry
    const aiApproveRes = await app.request(`/api/v1/approvals/${verdict.proposal_id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Role': 'ai_agent' },
      body: JSON.stringify({ decision: 'APPROVE' }),
    });
    expect(aiApproveRes.status).toBe(403);
    const aiErr = await aiApproveRes.json();
    expect(aiErr).toEqual({
      error: 'HUMAN_APPROVAL_REQUIRED',
      message:
        'AI agents can only read state and draft proposals. Human sign-off (A1/A2) is required to dispatch.',
    });

    // Human A2 approval succeeds and updates P4 + P9
    const humanApproveRes = await app.request(`/api/v1/approvals/${verdict.proposal_id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Role': 'A2_energy_manager' },
      body: JSON.stringify({ decision: 'APPROVE' }),
    });
    expect(humanApproveRes.status).toBe(200);
    const approveBody = (await humanApproveRes.json()) as {
      dispatched_kw: number;
      site_net_import_kw: number;
    };
    expect(approveBody.dispatched_kw).toBe(80);
    expect(approveBody.site_net_import_kw).toBe(500);

    const updatedSiteRes = await app.request('/api/v1/site/state');
    const updatedSite = (await updatedSiteRes.json()) as {
      P4: { value: number };
      P9: { value: number };
    };
    expect(updatedSite.P4.value).toBe(80);
    expect(updatedSite.P9.value).toBe(500);

    // Duplicate approval must return 409 PROPOSAL_ALREADY_DECIDED
    const dupRes = await app.request(`/api/v1/approvals/${verdict.proposal_id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Role': 'A1_crop_manager' },
      body: JSON.stringify({ decision: 'APPROVE' }),
    });
    expect(dupRes.status).toBe(409);

    const auditRes = await app.request('/api/v1/audit-log');
    const audit = (await auditRes.json()) as {
      entries: Array<{ event_type: string }>;
    };
    const types = audit.entries.map((e) => e.event_type);
    expect(types).toContain('AI_APPROVAL_BLOCKED');
    expect(types).toContain('HUMAN_APPROVED');
  });

  it('locks APPROVE with 409 DISPATCH_LOCKED in KASFLEX_SIMULATED_FEED but permits DRY_RUN_ACK and HOLD/ESCALATE', async () => {
    const app = createApp(createInMemoryStore());

    const switchRes = await app.request('/api/v1/demo/scenario', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scenario_id: 'KASFLEX_SIMULATED_FEED' }),
    });
    expect(switchRes.status).toBe(200);

    const valRes = await app.request('/api/v1/proposals/validate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Role': 'ai_agent' },
      body: JSON.stringify({
        asset_id: 'P4',
        action: 'CHARGE',
        requested_kw: 80,
        target_window: '10:15–10:30',
        rationale: 'KasFlex simulated feed test',
      }),
    });
    const verdict = (await valRes.json()) as {
      proposal_id: string;
      execution_mode: string;
      dispatch_allowed: boolean;
    };
    expect(verdict.execution_mode).toBe('SIMULATION_ONLY');
    expect(verdict.dispatch_allowed).toBe(false);

    // APPROVE must fail with 409 DISPATCH_LOCKED
    const lockedApprove = await app.request(`/api/v1/approvals/${verdict.proposal_id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Role': 'A2_energy_manager' },
      body: JSON.stringify({ decision: 'APPROVE' }),
    });
    expect(lockedApprove.status).toBe(409);
    const lockedBody = (await lockedApprove.json()) as { error: string; reason_codes: string[] };
    expect(lockedBody.error).toBe('DISPATCH_LOCKED');
    expect(lockedBody.reason_codes).toContain('SIMULATED_DATA_NO_DISPATCH');

    // DRY_RUN_ACK succeeds without mutating P4/P9
    const dryRunRes = await app.request(`/api/v1/approvals/${verdict.proposal_id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Role': 'A2_energy_manager' },
      body: JSON.stringify({ decision: 'DRY_RUN_ACK' }),
    });
    expect(dryRunRes.status).toBe(200);
    const dryRunBody = (await dryRunRes.json()) as {
      approval_status: string;
      dispatched_kw: number;
    };
    expect(dryRunBody.approval_status).toBe('DRY_RUN_ACKED');
    expect(dryRunBody.dispatched_kw).toBe(0);

    const siteAfter = (await (await app.request('/api/v1/site/state')).json()) as {
      P4: { value: number };
      P9: { value: number };
    };
    expect(siteAfter.P4.value).toBe(0);
    expect(siteAfter.P9.value).toBe(420);
  });

  it('rejects DRY_RUN_ACK in LIVE mode and returns 404/401 for missing proposal or missing role', async () => {
    const app = createApp(createInMemoryStore());

    const valRes = await app.request('/api/v1/proposals/validate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Role': 'ai_agent' },
      body: JSON.stringify({
        asset_id: 'P4',
        action: 'CHARGE',
        requested_kw: 50,
        target_window: '10:15–10:30',
        rationale: 'Live mode dry run check',
      }),
    });
    const { proposal_id } = (await valRes.json()) as { proposal_id: string };

    const dryInLive = await app.request(`/api/v1/approvals/${proposal_id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Role': 'A1_crop_manager' },
      body: JSON.stringify({ decision: 'DRY_RUN_ACK' }),
    });
    expect(dryInLive.status).toBe(409);

    const missingRole = await app.request(`/api/v1/approvals/${proposal_id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision: 'HOLD' }),
    });
    expect(missingRole.status).toBe(401);

    const notFound = await app.request('/api/v1/approvals/prop_unknown', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Role': 'A2_energy_manager' },
      body: JSON.stringify({ decision: 'HOLD' }),
    });
    expect(notFound.status).toBe(404);
  });

  it('supports ESCALATE on MISSING_OR_EXPIRED_CAP and exposes MCP tool manifest', async () => {
    const app = createApp(createInMemoryStore());

    await app.request('/api/v1/demo/scenario', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scenario_id: 'MISSING_OR_EXPIRED_CAP' }),
    });

    const valRes = await app.request('/api/v1/proposals/validate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Role': 'ai_agent' },
      body: JSON.stringify({
        asset_id: 'P4',
        action: 'CHARGE',
        requested_kw: 180,
        target_window: '10:15–10:30',
        rationale: 'Missing cap test',
      }),
    });
    const { proposal_id } = (await valRes.json()) as { proposal_id: string };

    const escRes = await app.request(`/api/v1/approvals/${proposal_id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Role': 'A2_energy_manager' },
      body: JSON.stringify({ decision: 'ESCALATE', note: 'Confirm 10:15-10:30 cap with A4' }),
    });
    expect(escRes.status).toBe(200);

    const toolsRes = await app.request('/api/v1/agent/tools');
    expect(toolsRes.status).toBe(200);
    const manifest = (await toolsRes.json()) as {
      tools: Array<{ name: string; status: string }>;
    };
    const available = manifest.tools.filter((t) => t.status === 'available').map((t) => t.name);
    const unavailable = manifest.tools.filter((t) => t.status === 'unavailable').map((t) => t.name);
    expect(available).toEqual([
      'read_site_state',
      'read_grid_envelope',
      'validate_draft_proposal',
      'read_audit_log',
    ]);
    expect(unavailable).toContain('write_plc_setpoint');
    expect(unavailable).toContain('approve_proposal');
  });

  it('persists state and audit entries using KvStateStore against a mock KVNamespace', async () => {
    const kvMap = new Map<string, string>();
    const mockKv = {
      get: async (key: string, type?: string) => {
        const raw = kvMap.get(key);
        if (!raw) return null;
        return type === 'json' ? JSON.parse(raw) : raw;
      },
      put: async (key: string, value: string) => {
        kvMap.set(key, value);
      },
    } as unknown as KVNamespace;

    const app = createApp(new KvStateStore(mockKv));
    const siteRes = await app.request('/api/v1/site/state');
    expect(siteRes.status).toBe(200);
    const site = (await siteRes.json()) as { storage_backend: string };
    expect(site.storage_backend).toBe('cloudflare_kv');
    expect(kvMap.has('greenhouse:state')).toBe(true);
    expect(kvMap.has('greenhouse:audit')).toBe(true);
  });
});
