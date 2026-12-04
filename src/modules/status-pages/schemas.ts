import { z } from 'zod';

export const slugSchema = z
  .string()
  .min(3)
  .max(50)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'use lowercase letters, digits and single hyphens');

export const statusPageBodySchema = z.object({
  slug: slugSchema,
  title: z.string().trim().min(1).max(100),
  monitorIds: z.array(z.uuid()).max(20),
});

export const updateStatusPageSchema = statusPageBodySchema
  .partial()
  .refine((body) => Object.keys(body).length > 0, 'send at least one field to update');

export const statusPageParamsSchema = z.object({ id: z.uuid() });
export const publicParamsSchema = z.object({ slug: slugSchema });
export const publicQuerySchema = z.object({ format: z.enum(['json', 'html']).optional() });

export const statusPageSchema = z.object({
  id: z.uuid(),
  slug: z.string(),
  title: z.string(),
  monitorIds: z.array(z.uuid()),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
});

export const publicStatusSchema = z.object({
  title: z.string(),
  overall: z.enum(['operational', 'degraded', 'down', 'unknown']),
  monitors: z.array(
    z.object({
      name: z.string(),
      status: z.enum(['up', 'down', 'unknown', 'paused']),
      uptime24h: z.number().nullable(),
      uptime30d: z.number().nullable(),
    }),
  ),
  generatedAt: z.iso.datetime({ offset: true }),
});

export type StatusPageBody = z.infer<typeof statusPageBodySchema>;
export type UpdateStatusPageBody = z.infer<typeof updateStatusPageSchema>;
export type PublicStatus = z.infer<typeof publicStatusSchema>;
