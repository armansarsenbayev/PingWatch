import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { renderStatusPage } from './html.js';
import {
  publicParamsSchema,
  publicQuerySchema,
  publicStatusSchema,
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

/** Public endpoint /status/:slug: JSON for machines, HTML for browsers. */
export const publicStatusRoutes: FastifyPluginAsyncZod<StatusPageRoutesOptions> = async (
  app,
  opts,
) => {
  app.get(
    '/status/:slug',
    {
      schema: {
        tags: ['status pages'],
        params: publicParamsSchema,
        querystring: publicQuerySchema,
        response: { 200: z.union([publicStatusSchema, z.string()]) },
      },
    },
    async (request, reply) => {
      const data = await opts.statusPagesService.getPublic(request.params.slug);
      void reply.header('cache-control', 'public, max-age=30');
      const wantsHtml =
        request.query.format === 'html' ||
        (request.query.format === undefined && request.headers.accept?.includes('text/html'));
      if (wantsHtml) return reply.type('text/html; charset=utf-8').send(renderStatusPage(data));
      return data;
    },
  );
};
