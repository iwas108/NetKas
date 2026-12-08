import { describe, expect, it } from 'vitest';
import { buildPreset } from '../src/engine/presets';
import { computeUncontrolledBaseKw, deriveExecutionMode, evaluateProposal } from '../src/engine/rules';

describe('Deterministic Rule Engine', () => {
  it('IMPORT_RESTART_BREACH trims 180 kW P4 request to 80 kW in LIVE mode', () => {
    const preset = buildPreset('IMPORT_RESTART_BREACH', 'in_memory');
    const verdict = evaluateProposal(preset.site, preset.envelope, preset.sample_proposal, 'prop_1');

    expect(verdict.status).toBe('TRIM_REQUIRED');
    expect(verdict.execution_mode).toBe('LIVE');
    expect(verdict.dispatch_allowed).toBe(true);
    expect(verdict.approved_max_kw).toBe(80);
    expect(verdict.projected_site_kw).toBe(600);
    expect(verdict.active_cap_kw).toBe(500);
    expect(verdict.reason_codes).toEqual(
      expect.arrayContaining(['IMPORT_CAP_EXCEEDED', 'TRIMMED_TO_HEADROOM']),
    );
  });

  it('MISSING_OR_EXPIRED_CAP blocks dispatch and suggests A4 escalation', () => {
    const preset = buildPreset('MISSING_OR_EXPIRED_CAP', 'in_memory');
    const verdict = evaluateProposal(preset.site, preset.envelope, preset.sample_proposal, 'prop_2');

    expect(verdict.status).toBe('BLOCKED');
    expect(verdict.dispatch_allowed).toBe(false);
    expect(verdict.approved_max_kw).toBe(0);
    expect(verdict.active_cap_kw).toBeNull();
    expect(verdict.reason_codes).toContain('CAP_MISSING');
    expect(verdict.suggested_escalation).toContain('A4');
  });

  it('STALE_METER_READING blocks 80 kW request when P9 is stale', () => {
    const preset = buildPreset('STALE_METER_READING', 'in_memory');
    const verdict = evaluateProposal(preset.site, preset.envelope, preset.sample_proposal, 'prop_3');

    expect(verdict.status).toBe('BLOCKED');
    expect(verdict.dispatch_allowed).toBe(false);
    expect(verdict.approved_max_kw).toBe(0);
    expect(verdict.reason_codes).toContain('DATA_STALE');
  });

  it('KASFLEX_SIMULATED_FEED passes kW math but forces SIMULATION_ONLY and dispatch_allowed: false', () => {
    const preset = buildPreset('KASFLEX_SIMULATED_FEED', 'in_memory');
    const verdict = evaluateProposal(preset.site, preset.envelope, preset.sample_proposal, 'prop_4');

    expect(verdict.status).toBe('ALLOW_FOR_APPROVAL');
    expect(verdict.execution_mode).toBe('SIMULATION_ONLY');
    expect(verdict.dispatch_allowed).toBe(false);
    expect(verdict.approved_max_kw).toBe(80);
    expect(verdict.projected_site_kw).toBe(500);
    expect(verdict.reason_codes).toEqual(
      expect.arrayContaining(['SIMULATED_DATA_NO_DISPATCH', 'WITHIN_IMPORT_CAP']),
    );
  });

  it('detects clock-based meter staleness even if is_stale flag is false', () => {
    const preset = buildPreset('IMPORT_RESTART_BREACH', 'in_memory');
    const tenMinutesLater = new Date(Date.parse(preset.site.reference_time) + 10 * 60 * 1000);
    const verdict = evaluateProposal(
      preset.site,
      preset.envelope,
      { ...preset.sample_proposal, requested_kw: 50 },
      'prop_clock_stale',
      tenMinutesLater,
    );

    expect(verdict.status).toBe('BLOCKED');
    expect(verdict.dispatch_allowed).toBe(false);
    expect(verdict.reason_codes).toContain('DATA_STALE');
  });

  it('detects clock-based cap expiration when referenceNow passes valid_until', () => {
    const preset = buildPreset('IMPORT_RESTART_BREACH', 'in_memory');
    const freshTs = new Date(Date.parse(preset.envelope.valid_until) + 60 * 1000).toISOString();
    preset.site.P1.timestamp = freshTs;
    preset.site.P1.valid_until = new Date(Date.parse(freshTs) + 5 * 60 * 1000).toISOString();
    preset.site.P7.timestamp = freshTs;
    preset.site.P7.valid_until = preset.site.P1.valid_until;
    preset.site.P9.timestamp = freshTs;
    preset.site.P9.valid_until = preset.site.P1.valid_until;

    const verdict = evaluateProposal(
      preset.site,
      preset.envelope,
      preset.sample_proposal,
      'prop_cap_exp',
      new Date(freshTs),
    );

    expect(verdict.status).toBe('BLOCKED');
    expect(verdict.reason_codes).toContain('CAP_MISSING');
  });

  it('clamps requested_kw to P4 max_charge_kw when headroom exceeds asset rating', () => {
    const preset = buildPreset('IMPORT_RESTART_BREACH', 'in_memory');
    preset.envelope.import_cap_kw = 650;
    preset.envelope.value = 650;
    const verdict = evaluateProposal(
      preset.site,
      preset.envelope,
      { ...preset.sample_proposal, requested_kw: 250 },
      'prop_max_clamp',
    );

    expect(verdict.status).toBe('TRIM_REQUIRED');
    expect(verdict.approved_max_kw).toBe(200);
    expect(verdict.reason_codes).toContain('ASSET_MAX_LIMIT_EXCEEDED');
  });

  it('blocks when uncontrolled base load exceeds cap', () => {
    const preset = buildPreset('IMPORT_RESTART_BREACH', 'in_memory');
    preset.site.P1.value = 450;
    preset.site.P9.value = 530;
    const verdict = evaluateProposal(
      preset.site,
      preset.envelope,
      { ...preset.sample_proposal, requested_kw: 20 },
      'prop_base_exceeds',
    );

    expect(verdict.status).toBe('BLOCKED');
    expect(verdict.approved_max_kw).toBe(0);
    expect(verdict.reason_codes).toContain('BASE_LOAD_EXCEEDS_CAP');
  });

  it('does not double-count already-charging P4 power on re-validation', () => {
    const preset = buildPreset('IMPORT_RESTART_BREACH', 'in_memory');
    preset.site.P4.value = 80;
    preset.site.P4.current_charge_kw.value = 80;
    preset.site.P9.value = 500;

    expect(computeUncontrolledBaseKw(preset.site)).toBe(420);
    const verdict = evaluateProposal(
      preset.site,
      preset.envelope,
      { ...preset.sample_proposal, requested_kw: 80 },
      'prop_revalidate',
    );
    expect(verdict.status).toBe('ALLOW_FOR_APPROVAL');
    expect(verdict.approved_max_kw).toBe(80);
    expect(verdict.projected_site_kw).toBe(500);
  });

  it('deriveExecutionMode marks assumed cap as SIMULATION_ONLY', () => {
    const preset = buildPreset('IMPORT_RESTART_BREACH', 'in_memory');
    preset.envelope.data_origin = 'assumed';
    const mode = deriveExecutionMode(preset.site, preset.envelope);
    expect(mode.execution_mode).toBe('SIMULATION_ONLY');
    expect(mode.non_measured_sources[0]).toContain('assumed');
  });
});
