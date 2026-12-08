import { z } from '@hono/zod-openapi';
import { DataOriginSchema } from './telemetry';

export const GridCapSourceSchema = z.enum(['CSP_A4', 'SITE_CONTRACT']).openapi({
  example: 'CSP_A4',
});

export const GridEnvelopeSchema = z
  .object({
    window_start: z.string().openapi({ format: 'date-time', example: '2026-12-08T10:15:00.000Z' }),
    window_end: z.string().openapi({ format: 'date-time', example: '2026-12-08T10:30:00.000Z' }),
    window_label: z.string().openapi({ example: '10:15–10:30' }),
    value: z.number().nullable().openapi({ description: 'Mirrors import_cap_kw for uniform provenance checks', example: 500 }),
    unit: z.literal('kW'),
    import_cap_kw: z.number().nullable().openapi({ example: 500 }),
    site_contract_limit_kw: z.number().openapi({ example: 650 }),
    source: GridCapSourceSchema,
    provider_actor: z.literal('A4'),
    timestamp: z.string().openapi({ format: 'date-time', example: '2026-12-08T10:14:30.000Z' }),
    valid_until: z.string().openapi({ format: 'date-time', example: '2026-12-08T10:30:00.000Z' }),
    is_stale: z.boolean().openapi({ example: false }),
    data_origin: DataOriginSchema,
    is_missing_or_expired: z.boolean().openapi({ example: false }),
  })
  .openapi('GridEnvelope');

export type GridCapSource = z.infer<typeof GridCapSourceSchema>;
export type GridEnvelope = z.infer<typeof GridEnvelopeSchema>;
