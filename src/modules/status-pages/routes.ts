import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  statusPageBodySchema,
  statusPageParamsSchema,
  statusPageSchema,
  updateStatusPageSchema,
} from './schemas.js';
import type { StatusPagesService } from './service.js';

export interface StatusPageRoutesOptions {
  statusPagesService: StatusPagesService;
}

/** Owner endpoints under /api/v1/status-pages. */
export const statusPageRoutes: FastifyPluginAsyncZod<StatusPageRoutesOptions> = async (
  app,
  opts,
) => {
  const service = opts.statusPagesService;
  const docs = { tags: ['status pages'], security: [{ bearerAuth: [] }] };
  app.addHook('onRequest', app.authenticate);

  app.get(
    '/status-pages',
    { schema: { ...docs, response: { 200: z.object({ items: z.array(statusPageSchema) }) } } },
    async (request) => service.list(request.user.sub),
  );

  app.post(
    '/status-pages',
    { schema: { ...docs, body: statusPageBodySchema, response: { 201: statusPageSchema } } },
    async (request, reply) =>
      reply.code(201).send(await service.create(request.user.sub, request.body)),
  );

  app.get(
    '/status-pages/:id',
    { schema: { ...docs, params: statusPageParamsSchema, response: { 200: statusPageSchema } } },
    async (request) => service.get(request.user.sub, request.params.id),
  );

  app.patch(
    '/status-pages/:id',
    {
      schema: {
        ...docs,
        params: statusPageParamsSchema,
        body: updateStatusPageSchema,
        response: { 200: statusPageSchema },
      },
    },
    async (request) => service.update(request.user.sub, request.params.id, request.body),
  );

  app.delete(
    '/status-pages/:id',
    { schema: { ...docs, params: statusPageParamsSchema, response: { 204: z.null() } } },
    async (request, reply) => {
      await service.remove(request.user.sub, request.params.id);
      return reply.code(204).send(null);
    },
  );
};
