import { z } from 'zod';

// Field rules without defaults: PATCH reuses them, and a default there would
// silently overwrite fields the client did not send.
const fields = {
  name: z.string().trim().min(1).max(100),
  url: z.url({ protocol: /^https?$/ }).max(2048),
  method: z.enum(['GET', 'HEAD']),
  intervalSec: z.number().int().min(30).max(3600),
  timeoutMs: z.number().int().min(1000).max(30_000),
  expectedStatus: z.number().int().min(100).max(599),
  keyword: z.string().min(1).max(200).nullable(),
};

export const createMonitorSchema = z.object({
  name: fields.name,
  url: fields.url,
  method: fields.method.default('GET'),
  intervalSec: fields.intervalSec.default(60),
  timeoutMs: fields.timeoutMs.default(10_000),
  expectedStatus: fields.expectedStatus.default(200),
  keyword: fields.keyword.default(null),
});

export const updateMonitorSchema = z
  .object(fields)
  .partial()
  .refine((body) => Object.keys(body).length > 0, 'send at least one field to update');

export const monitorParamsSchema = z.object({ id: z.uuid() });

export const listQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export const monitorSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  url: z.string(),
  method: z.enum(['GET', 'HEAD']),
  intervalSec: z.number(),
  timeoutMs: z.number(),
  expectedStatus: z.number(),
  keyword: z.string().nullable(),
  isPaused: z.boolean(),
  lastStatus: z.enum(['unknown', 'up', 'down']),
  nextCheckAt: z.iso.datetime({ offset: true }),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
});

export const monitorListSchema = z.object({
  items: z.array(monitorSchema),
  total: z.number(),
  limit: z.number(),
  offset: z.number(),
});

export const checksQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(500).default(50),
  before: z.iso.datetime({ offset: true }).optional(),
});

export const checkSchema = z.object({
  checkedAt: z.iso.datetime({ offset: true }),
  isUp: z.boolean(),
  statusCode: z.number().nullable(),
  latencyMs: z.number().nullable(),
  error: z.string().nullable(),
});

export const checkListSchema = z.object({ items: z.array(checkSchema) });

export const incidentListSchema = z.object({
  items: z.array(
    z.object({
      id: z.uuid(),
      startedAt: z.iso.datetime({ offset: true }),
      resolvedAt: z.iso.datetime({ offset: true }).nullable(),
      cause: z.string().nullable(),
    }),
  ),
});

export const statsQuerySchema = z.object({
  range: z.enum(['24h', '7d', '30d']).default('24h'),
});

const nullablePercent = z.number().nullable();

export const statsSchema = z.object({
  range: z.enum(['24h', '7d', '30d']),
  uptimePercent: z.object({
    '24h': nullablePercent,
    '7d': nullablePercent,
    '30d': nullablePercent,
  }),
  latencyMs24h: z.object({ p50: z.number().nullable(), p95: z.number().nullable() }),
  hourly: z.array(
    z.object({
      hour: z.iso.datetime({ offset: true }),
      total: z.number(),
      failures: z.number(),
      uptimePercent: nullablePercent,
      p50Ms: z.number().nullable(),
      p95Ms: z.number().nullable(),
    }),
  ),
});

export const manualCheckSchema = z.object({ jobId: z.string() });

export type CreateMonitorInput = z.infer<typeof createMonitorSchema>;
export type UpdateMonitorInput = z.infer<typeof updateMonitorSchema>;
export type MonitorResponse = z.infer<typeof monitorSchema>;
