import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  checkListSchema,
  checksQuerySchema,
  createMonitorSchema,
  incidentListSchema,
  listQuerySchema,
  manualCheckSchema,
  monitorListSchema,
  monitorParamsSchema,
  monitorSchema,
  statsQuerySchema,
  statsSchema,
  updateMonitorSchema,
} from './schemas.js';
import type { StatsService } from '../stats/service.js';
import type { MonitorsService } from './service.js';

export interface MonitorRoutesOptions {
  monitorsService: MonitorsService;
  statsService: StatsService;
}

export const monitorRoutes: FastifyPluginAsyncZod<MonitorRoutesOptions> = async (app, opts) => {
  const service = opts.monitorsService;
  const docs = { tags: ['monitors'], security: [{ bearerAuth: [] }] };

  app.addHook('onRequest', app.authenticate);

  app.get(
    '/monitors',
    { schema: { ...docs, querystring: listQuerySchema, response: { 200: monitorListSchema } } },
    async (request) => service.list(request.user.sub, request.query.limit, request.query.offset),
  );

  app.post(
    '/monitors',
    { schema: { ...docs, body: createMonitorSchema, response: { 201: monitorSchema } } },
    async (request, reply) =>
      reply.code(201).send(await service.create(request.user.sub, request.body)),
  );

  app.get(
    '/monitors/:id',
    { schema: { ...docs, params: monitorParamsSchema, response: { 200: monitorSchema } } },
    async (request) => service.get(request.user.sub, request.params.id),
  );

  app.patch(
    '/monitors/:id',
    {
      schema: {
        ...docs,
        params: monitorParamsSchema,
        body: updateMonitorSchema,
        response: { 200: monitorSchema },
      },
    },
    async (request) => service.update(request.user.sub, request.params.id, request.body),
  );

  app.delete(
    '/monitors/:id',
    { schema: { ...docs, params: monitorParamsSchema, response: { 204: z.null() } } },
    async (request, reply) => {
      await service.remove(request.user.sub, request.params.id);
      return reply.code(204).send(null);
    },
  );

  app.get(
    '/monitors/:id/checks',
    {
      schema: {
        ...docs,
        params: monitorParamsSchema,
        querystring: checksQuerySchema,
        response: { 200: checkListSchema },
      },
    },
    async (request) =>
      service.listChecks(
        request.user.sub,
        request.params.id,
        request.query.limit,
        request.query.before,
      ),
  );

  app.get(
    '/monitors/:id/stats',
    {
      schema: {
        ...docs,
        params: monitorParamsSchema,
        querystring: statsQuerySchema,
        response: { 200: statsSchema },
      },
    },
    async (request) => {
      await service.get(request.user.sub, request.params.id); // 404 unless it is mine
      return opts.statsService.getStats(request.params.id, request.query.range);
    },
  );

  app.get(
    '/monitors/:id/incidents',
    { schema: { ...docs, params: monitorParamsSchema, response: { 200: incidentListSchema } } },
    async (request) => service.listIncidents(request.user.sub, request.params.id),
  );

  app.post(
    '/monitors/:id/check',
    {
      // One manual check per monitor every 10 seconds: the API must not become a load tool.
      config: {
        rateLimit: {
          max: 1,
          timeWindow: '10 seconds',
          keyGenerator: (request) => `manual-check:${(request.params as { id: string }).id}`,
        },
      },
      schema: { ...docs, params: monitorParamsSchema, response: { 202: manualCheckSchema } },
    },
    async (request, reply) =>
      reply.code(202).send(await service.requestCheck(request.user.sub, request.params.id)),
  );

  app.post(
    '/monitors/:id/pause',
    { schema: { ...docs, params: monitorParamsSchema, response: { 200: monitorSchema } } },
    async (request) => service.setPaused(request.user.sub, request.params.id, true),
  );

  app.post(
    '/monitors/:id/resume',
    { schema: { ...docs, params: monitorParamsSchema, response: { 200: monitorSchema } } },
    async (request) => service.setPaused(request.user.sub, request.params.id, false),
  );
};
