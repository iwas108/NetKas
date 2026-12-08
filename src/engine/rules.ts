import type { ProposalInput, RuleVerdict } from '../schemas/decisions';
import type { GridEnvelope } from '../schemas/grid';
import type { ExecutionMode, SiteState, TelemetryReading } from '../schemas/telemetry';

export const MAX_TELEMETRY_AGE_MS = 5 * 60 * 1000;

export function roundKw(n: number): number {
  return Math.round(n * 100) / 100;
}

export function deriveExecutionMode(
  site: SiteState,
  envelope: GridEnvelope,
): { execution_mode: ExecutionMode; non_measured_sources: string[] } {
  const nonMeasured: string[] = [];

  if (site.P1.data_origin !== 'measured') {
    nonMeasured.push(`P1 (${site.P1.data_origin}: ${site.P1.source})`);
  }
  if (site.P7.data_origin !== 'measured') {
    nonMeasured.push(`P7 (${site.P7.data_origin}: ${site.P7.source})`);
  }
  if (site.P9.data_origin !== 'measured') {
    nonMeasured.push(`P9 (${site.P9.data_origin}: ${site.P9.source})`);
  }
  if (envelope.data_origin !== 'measured') {
    nonMeasured.push(`grid_cap (${envelope.data_origin}: ${envelope.source})`);
  }

  return {
    execution_mode: nonMeasured.length > 0 ? 'SIMULATION_ONLY' : 'LIVE',
    non_measured_sources: nonMeasured,
  };
}

export function computeUncontrolledBaseKw(site: SiteState): number {
  const protectedSum = roundKw(site.P1.value + site.P7.value);
  const meterDerivedBase = roundKw(site.P9.value - site.P4.current_charge_kw.value);
  return Math.max(protectedSum, meterDerivedBase);
}

export function isReadingStale(reading: TelemetryReading, nowMs: number): boolean {
  if (reading.is_stale) return true;
  const validUntilMs = Date.parse(reading.valid_until);
  if (Number.isNaN(validUntilMs) || validUntilMs < nowMs) return true;
  const timestampMs = Date.parse(reading.timestamp);
  if (Number.isNaN(timestampMs) || nowMs - timestampMs > MAX_TELEMETRY_AGE_MS) return true;
  return false;
}

export function isEnvelopeMissingOrExpired(envelope: GridEnvelope, nowMs: number): boolean {
  if (envelope.is_missing_or_expired) return true;
  if (envelope.import_cap_kw === null || envelope.value === null) return true;
  const validUntilMs = Date.parse(envelope.valid_until);
  if (Number.isNaN(validUntilMs) || validUntilMs < nowMs) return true;
  return false;
}

export function evaluateProposal(
  site: SiteState,
  envelope: GridEnvelope,
  input: ProposalInput,
  proposalId: string,
  referenceNow: Date = new Date(site.reference_time),
): RuleVerdict {
  const nowMs = referenceNow.getTime();
  const { execution_mode, non_measured_sources } = deriveExecutionMode(site, envelope);
  const isSimulationLocked = execution_mode === 'SIMULATION_ONLY';
  const reasonCodes: string[] = [];

  if (isSimulationLocked) {
    reasonCodes.push('SIMULATED_DATA_NO_DISPATCH');
  }

  const uncontrolledBaseKw = computeUncontrolledBaseKw(site);
  const projectedSiteKw = roundKw(uncontrolledBaseKw + input.requested_kw);

  const capMissing = isEnvelopeMissingOrExpired(envelope, nowMs);
  if (capMissing) {
    reasonCodes.push('CAP_MISSING');
  }

  const meterStale =
    isReadingStale(site.P9, nowMs) ||
    isReadingStale(site.P1, nowMs) ||
    isReadingStale(site.P7, nowMs);
  if (meterStale) {
    reasonCodes.push('DATA_STALE');
  }

  if (capMissing) {
    const staleNote = meterStale
      ? ' Site telemetry is also stale and must be verified.'
      : '';
    return {
      proposal_id: proposalId,
      status: 'BLOCKED',
      execution_mode,
      dispatch_allowed: false,
      approved_max_kw: 0,
      projected_site_kw: projectedSiteKw,
      active_cap_kw: null,
      reason_codes: reasonCodes,
      plain_summary: `Active 15-minute import cap for ${envelope.window_label} is missing or expired. Blocking P4 charge increase (${input.requested_kw} kW) to protect crop heating (P1+P7 = ${uncontrolledBaseKw} kW).${staleNote}`,
      suggested_escalation: meterStale
        ? 'Escalate to A4 (Congestion Provider) to confirm the active window cap and A2 (Energy Manager) to verify P9 telemetry.'
        : 'Escalate to A4 (Congestion Provider) to confirm the active 15-minute import cap before allowing P4 charge.',
    };
  }

  const effectiveCapKw = roundKw(
    Math.min(envelope.import_cap_kw!, envelope.site_contract_limit_kw),
  );

  if (meterStale) {
    return {
      proposal_id: proposalId,
      status: 'BLOCKED',
      execution_mode,
      dispatch_allowed: false,
      approved_max_kw: 0,
      projected_site_kw: projectedSiteKw,
      active_cap_kw: effectiveCapKw,
      reason_codes: reasonCodes,
      plain_summary: `P9 site meter or base telemetry is stale (exceeds 5-minute freshness window). Holding any P4 power increase (${input.requested_kw} kW) until fresh telemetry is verified.`,
      suggested_escalation:
        'Escalate to A2 (Energy Manager) to verify live P9 site meter telemetry before dispatching.',
    };
  }

  if (uncontrolledBaseKw > effectiveCapKw) {
    reasonCodes.push('BASE_LOAD_EXCEEDS_CAP');
    return {
      proposal_id: proposalId,
      status: 'BLOCKED',
      execution_mode,
      dispatch_allowed: false,
      approved_max_kw: 0,
      projected_site_kw: projectedSiteKw,
      active_cap_kw: effectiveCapKw,
      reason_codes: reasonCodes,
      plain_summary: `Protected base load (${uncontrolledBaseKw} kW) already exceeds the ${effectiveCapKw} kW import cap. Blocking all P4 charging.`,
      suggested_escalation:
        'Escalate to A1 (Crop Manager) and A2 (Energy Manager) to review base load shedding or cap relief.',
    };
  }

  const headroomKw = Math.max(0, roundKw(effectiveCapKw - uncontrolledBaseKw));
  const safeMaxKw = roundKw(Math.min(headroomKw, site.P4.max_charge_kw));

  if (input.requested_kw > safeMaxKw) {
    if (safeMaxKw === 0) {
      reasonCodes.push('NO_IMPORT_HEADROOM');
      return {
        proposal_id: proposalId,
        status: 'BLOCKED',
        execution_mode,
        dispatch_allowed: false,
        approved_max_kw: 0,
        projected_site_kw: projectedSiteKw,
        active_cap_kw: effectiveCapKw,
        reason_codes: reasonCodes,
        plain_summary: `Zero import headroom remains under the ${effectiveCapKw} kW cap (base load ${uncontrolledBaseKw} kW). Blocking P4 charge request.`,
        suggested_escalation:
          'Escalate to A2 (Energy Manager) to defer P4 charging to the next 15-minute window.',
      };
    }

    if (projectedSiteKw > effectiveCapKw) {
      reasonCodes.push('IMPORT_CAP_EXCEEDED', 'TRIMMED_TO_HEADROOM');
    }
    if (input.requested_kw > site.P4.max_charge_kw) {
      reasonCodes.push('ASSET_MAX_LIMIT_EXCEEDED');
    }

    const lockNote = isSimulationLocked
      ? ` Hardware dispatch remains locked (${non_measured_sources.join(', ')}).`
      : '';

    return {
      proposal_id: proposalId,
      status: 'TRIM_REQUIRED',
      execution_mode,
      dispatch_allowed: !isSimulationLocked,
      approved_max_kw: safeMaxKw,
      projected_site_kw: projectedSiteKw,
      active_cap_kw: effectiveCapKw,
      reason_codes: reasonCodes,
      plain_summary: `Protected crop heat & base loads (${uncontrolledBaseKw} kW) plus ${input.requested_kw} kW P4 restart would reach ${projectedSiteKw} kW, exceeding the ${effectiveCapKw} kW cap. Trimmed to safe rate ${safeMaxKw} kW for A2 approval.${lockNote}`,
      suggested_escalation: isSimulationLocked
        ? 'Verify measured P9 meter and A4 cap feeds before enabling live hardware dispatch.'
        : null,
    };
  }

  reasonCodes.push('WITHIN_IMPORT_CAP');
  const requestedRounded = roundKw(input.requested_kw);

  if (isSimulationLocked) {
    return {
      proposal_id: proposalId,
      status: 'ALLOW_FOR_APPROVAL',
      execution_mode,
      dispatch_allowed: false,
      approved_max_kw: requestedRounded,
      projected_site_kw: projectedSiteKw,
      active_cap_kw: effectiveCapKw,
      reason_codes: reasonCodes,
      plain_summary: `Feasibility math passes (${uncontrolledBaseKw} + ${requestedRounded} = ${projectedSiteKw} kW ≤ ${effectiveCapKw} kW cap), BUT non-measured inputs (${non_measured_sources.join(', ')}) force SIMULATION_ONLY. Real hardware dispatch is locked.`,
      suggested_escalation:
        'Verify measured P9 telemetry and A4 cap feed before live hardware dispatch (or log a non-dispatching DRY_RUN_ACK).',
    };
  }

  return {
    proposal_id: proposalId,
    status: 'ALLOW_FOR_APPROVAL',
    execution_mode,
    dispatch_allowed: true,
    approved_max_kw: requestedRounded,
    projected_site_kw: projectedSiteKw,
    active_cap_kw: effectiveCapKw,
    reason_codes: reasonCodes,
    plain_summary: `Safe to approve P4 charge at ${requestedRounded} kW: projected site import (${projectedSiteKw} kW) stays within the ${effectiveCapKw} kW cap while protecting ${uncontrolledBaseKw} kW base crop heating.`,
    suggested_escalation: null,
  };
}
