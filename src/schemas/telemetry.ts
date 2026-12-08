import { z } from '@hono/zod-openapi';

export const DataOriginSchema = z.enum(['measured', 'simulated', 'assumed']).openapi({
  description: 'Data provenance classification for safety & simulation locking',
  example: 'measured',
});

export const ExecutionModeSchema = z.enum(['LIVE', 'SIMULATION_ONLY']).openapi({
  description: 'LIVE when all critical telemetry and grid cap inputs are measured; SIMULATION_ONLY otherwise',
  example: 'LIVE',
});

export const ScenarioIdSchema = z
  .enum([
    'IMPORT_RESTART_BREACH',
    'MISSING_OR_EXPIRED_CAP',
    'STALE_METER_READING',
    'KASFLEX_SIMULATED_FEED',
  ])
  .openapi({
    description: 'Active demo preset identifier',
    example: 'IMPORT_RESTART_BREACH',
  });

export const StorageBackendSchema = z.enum(['cloudflare_kv', 'in_memory']).openapi({
  example: 'in_memory',
});

const ProvenanceShape = {
  timestamp: z.string().openapi({ format: 'date-time', example: '2026-12-08T10:15:35.000Z' }),
  valid_until: z.string().openapi({ format: 'date-time', example: '2026-12-08T10:20:35.000Z' }),
  source: z.string().openapi({ example: 'edge_plc_meter' }),
  is_stale: z.boolean().openapi({ example: false }),
  data_origin: DataOriginSchema,
};

export const TelemetryReadingSchema = z
  .object({
    value: z.number().openapi({ example: 340 }),
    unit: z.string().openapi({ example: 'kW' }),
    ...ProvenanceShape,
  })
  .openapi('TelemetryReading');

export const AssetTelemetrySchema = TelemetryReadingSchema.extend({
  asset_id: z.enum(['P1', 'P7', 'P9']).openapi({ example: 'P1' }),
  label: z.string().openapi({ example: 'Crop heating' }),
}).openapi('AssetTelemetry');

export const BatteryTelemetrySchema = z
  .object({
    asset_id: z.literal('P4'),
    label: z.string().openapi({ example: 'Battery storage' }),
    value: z.number().openapi({ description: 'Current charge power in kW (mirrors current_charge_kw.value)', example: 0 }),
    unit: z.literal('kW'),
    ...ProvenanceShape,
    soc_pct: TelemetryReadingSchema.openapi({
      example: {
        value: 32,
        unit: '%',
        timestamp: '2026-12-08T10:15:35.000Z',
        valid_until: '2026-12-08T10:20:35.000Z',
        source: 'bms_p4_controller',
        is_stale: false,
        data_origin: 'measured',
      },
    }),
    current_charge_kw: TelemetryReadingSchema,
    max_charge_kw: z.number().openapi({ example: 200 }),
    pending_timer_request_kw: z.number().openapi({ example: 180 }),
  })
  .openapi('BatteryTelemetry');

export const SiteStateSchema = z
  .object({
    scenario_id: ScenarioIdSchema,
    site_id: z.string().openapi({ example: 'NL-WESTLAND-GH-01' }),
    reference_time: z.string().openapi({ format: 'date-time', example: '2026-12-08T10:16:00.000Z' }),
    updated_at: z.string().openapi({ format: 'date-time', example: '2026-12-08T10:16:00.000Z' }),
    execution_mode: ExecutionModeSchema,
    protected_base_load_kw: z.number().openapi({ example: 420 }),
    storage_backend: StorageBackendSchema,
    P1: AssetTelemetrySchema,
    P7: AssetTelemetrySchema,
    P4: BatteryTelemetrySchema,
    P9: AssetTelemetrySchema,
  })
  .openapi('SiteState');

export type DataOrigin = z.infer<typeof DataOriginSchema>;
export type ExecutionMode = z.infer<typeof ExecutionModeSchema>;
export type ScenarioId = z.infer<typeof ScenarioIdSchema>;
export type StorageBackend = z.infer<typeof StorageBackendSchema>;
export type TelemetryReading = z.infer<typeof TelemetryReadingSchema>;
export type AssetTelemetry = z.infer<typeof AssetTelemetrySchema>;
export type BatteryTelemetry = z.infer<typeof BatteryTelemetrySchema>;
export type SiteState = z.infer<typeof SiteStateSchema>;
