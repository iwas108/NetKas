import type { ProposalInput } from '../schemas/decisions';
import type { GridEnvelope } from '../schemas/grid';
import type { ScenarioId, SiteState, StorageBackend } from '../schemas/telemetry';
import { deriveExecutionMode } from './rules';

export interface PresetBundle {
  description: string;
  site: SiteState;
  envelope: GridEnvelope;
  sample_proposal: ProposalInput;
}

export function getSampleProposal(scenarioId: ScenarioId): ProposalInput {
  switch (scenarioId) {
    case 'IMPORT_RESTART_BREACH':
      return {
        asset_id: 'P4',
        action: 'CHARGE',
        requested_kw: 180,
        target_window: '10:15–10:30',
        rationale: 'Post-congestion battery restart timer requesting 180 kW charge rate',
      };
    case 'MISSING_OR_EXPIRED_CAP':
      return {
        asset_id: 'P4',
        action: 'CHARGE',
        requested_kw: 180,
        target_window: '10:15–10:30',
        rationale: 'Battery restart timer requesting 180 kW while A4 cap feed is missing/expired',
      };
    case 'STALE_METER_READING':
      return {
        asset_id: 'P4',
        action: 'CHARGE',
        requested_kw: 80,
        target_window: '10:15–10:30',
        rationale: 'Requesting 80 kW P4 charge while P9 site meter telemetry is stale (>5 min)',
      };
    case 'KASFLEX_SIMULATED_FEED':
      return {
        asset_id: 'P4',
        action: 'CHARGE',
        requested_kw: 80,
        target_window: '10:15–10:30',
        rationale: 'KasFlex GreenLight-Gym2 simulated schedule proposing 80 kW P4 charge',
      };
  }
}

export function buildPreset(
  scenarioId: ScenarioId,
  storageBackend: StorageBackend,
  date: Date = new Date(),
): PresetBundle {
  const day = date.toISOString().slice(0, 10);
  const referenceTime = `${day}T10:16:00.000Z`;
  const freshTs = `${day}T10:15:35.000Z`;
  const freshValidUntil = `${day}T10:20:35.000Z`;
  const windowStart = `${day}T10:15:00.000Z`;
  const windowEnd = `${day}T10:30:00.000Z`;
  const capTs = `${day}T10:14:30.000Z`;

  const isSimulated = scenarioId === 'KASFLEX_SIMULATED_FEED';
  const isStaleMeter = scenarioId === 'STALE_METER_READING';
  const isMissingCap = scenarioId === 'MISSING_OR_EXPIRED_CAP';

  const telemetrySource = isSimulated ? 'kasflex_greenlight_sim' : 'edge_plc_meter';
  const telemetryOrigin = isSimulated ? 'simulated' : 'measured';

  const p9Timestamp = isStaleMeter ? `${day}T10:08:12.000Z` : freshTs;
  const p9ValidUntil = isStaleMeter ? `${day}T10:13:12.000Z` : freshValidUntil;

  const site: SiteState = {
    scenario_id: scenarioId,
    site_id: 'NL-WESTLAND-GH-01',
    reference_time: referenceTime,
    updated_at: referenceTime,
    execution_mode: isSimulated ? 'SIMULATION_ONLY' : 'LIVE',
    protected_base_load_kw: 420,
    storage_backend: storageBackend,
    P1: {
      asset_id: 'P1',
      label: 'Crop heating',
      value: 340,
      unit: 'kW',
      timestamp: freshTs,
      valid_until: freshValidUntil,
      source: telemetrySource,
      is_stale: false,
      data_origin: telemetryOrigin,
    },
    P7: {
      asset_id: 'P7',
      label: 'Base lights & pumps',
      value: 80,
      unit: 'kW',
      timestamp: freshTs,
      valid_until: freshValidUntil,
      source: telemetrySource,
      is_stale: false,
      data_origin: telemetryOrigin,
    },
    P4: {
      asset_id: 'P4',
      label: 'Battery storage',
      value: 0,
      unit: 'kW',
      timestamp: freshTs,
      valid_until: freshValidUntil,
      source: isSimulated ? 'kasflex_greenlight_sim' : 'bms_p4_controller',
      is_stale: false,
      data_origin: telemetryOrigin,
      soc_pct: {
        value: 32,
        unit: '%',
        timestamp: freshTs,
        valid_until: freshValidUntil,
        source: isSimulated ? 'kasflex_greenlight_sim' : 'bms_p4_controller',
        is_stale: false,
        data_origin: telemetryOrigin,
      },
      current_charge_kw: {
        value: 0,
        unit: 'kW',
        timestamp: freshTs,
        valid_until: freshValidUntil,
        source: isSimulated ? 'kasflex_greenlight_sim' : 'bms_p4_controller',
        is_stale: false,
        data_origin: telemetryOrigin,
      },
      max_charge_kw: 200,
      pending_timer_request_kw:
        scenarioId === 'IMPORT_RESTART_BREACH' || isMissingCap ? 180 : 80,
    },
    P9: {
      asset_id: 'P9',
      label: 'Site net import meter',
      value: 420,
      unit: 'kW',
      timestamp: p9Timestamp,
      valid_until: p9ValidUntil,
      source: isSimulated ? 'kasflex_greenlight_sim' : 'p9_smart_meter',
      is_stale: isStaleMeter,
      data_origin: telemetryOrigin,
    },
  };

  const envelope: GridEnvelope = isMissingCap
    ? {
        window_start: windowStart,
        window_end: windowEnd,
        window_label: '10:15–10:30',
        value: null,
        unit: 'kW',
        import_cap_kw: null,
        site_contract_limit_kw: 650,
        source: 'CSP_A4',
        provider_actor: 'A4',
        timestamp: `${day}T09:45:00.000Z`,
        valid_until: `${day}T10:00:00.000Z`,
        is_stale: true,
        data_origin: 'measured',
        is_missing_or_expired: true,
      }
    : {
        window_start: windowStart,
        window_end: windowEnd,
        window_label: '10:15–10:30',
        value: 500,
        unit: 'kW',
        import_cap_kw: 500,
        site_contract_limit_kw: 650,
        source: 'CSP_A4',
        provider_actor: 'A4',
        timestamp: capTs,
        valid_until: windowEnd,
        is_stale: false,
        data_origin: isSimulated ? 'assumed' : 'measured',
        is_missing_or_expired: false,
      };

  site.execution_mode = deriveExecutionMode(site, envelope).execution_mode;

  const descriptions: Record<ScenarioId, string> = {
    IMPORT_RESTART_BREACH:
      'Battery P4 timer restarts at 180 kW over 420 kW protected base load (600 kW > 500 kW cap). Trims safely to 80 kW.',
    MISSING_OR_EXPIRED_CAP:
      'A4 congestion cap for 10:15–10:30 is missing/expired. Rule engine blocks P4 charge and escalates to A4.',
    STALE_METER_READING:
      'P9 site meter update is >5 minutes old (stale). Rule engine blocks any power increase until verified.',
    KASFLEX_SIMULATED_FEED:
      'KasFlex simulated telemetry + assumed cap pass kW math (420 + 80 = 500 kW) but lock hardware in SIMULATION_ONLY.',
  };

  return {
    description: descriptions[scenarioId],
    site,
    envelope,
    sample_proposal: getSampleProposal(scenarioId),
  };
}
