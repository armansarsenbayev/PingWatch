import { createServer, type Server } from 'node:http';
import { collectDefaultMetrics, Counter, Gauge, Histogram, Registry } from 'prom-client';

/**
 * One registry per process (api, worker, scheduler). Every metric carries a `process` label
 * through the registry's default labels, so dashboards can tell the processes apart.
 */
export function createRegistry(processName: 'api' | 'worker' | 'scheduler'): Registry {
  const registry = new Registry();
  registry.setDefaultLabels({ process: processName });
  collectDefaultMetrics({ register: registry, prefix: 'pingwatch_' });
  return registry;
}

export function createApiMetrics(registry: Registry) {
  return {
    httpDuration: new Histogram({
      name: 'http_request_duration_seconds',
      help: 'API request duration by route and status code',
      labelNames: ['method', 'route', 'status_code'] as const,
      buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5],
      registers: [registry],
    }),
  };
}
export type ApiMetrics = ReturnType<typeof createApiMetrics>;

export function createWorkerMetrics(registry: Registry) {
  return {
    checks: new Counter({
      name: 'pingwatch_checks_total',
      help: 'Checks run by the worker, by result',
      labelNames: ['result'] as const,
      registers: [registry],
    }),
    checkLatency: new Histogram({
      name: 'pingwatch_check_latency_seconds',
      help: 'Response time of monitored targets',
      buckets: [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 30],
      registers: [registry],
    }),
    alerts: new Counter({
      name: 'pingwatch_alerts_total',
      help: 'Alert jobs by outcome',
      labelNames: ['result'] as const,
      registers: [registry],
    }),
  };
}
export type WorkerMetrics = ReturnType<typeof createWorkerMetrics>;

export interface SchedulerCollectors {
  queueCounts: () => Promise<Record<string, Record<string, number>>>;
  schedulerLagSeconds: () => Promise<number>;
  openIncidents: () => Promise<number>;
}

/**
 * Gauges that are read when Prometheus scrapes, not on every event:
 * queue depth, how late the scheduler is and how many incidents are open.
 */
export function createSchedulerMetrics(registry: Registry, collect: SchedulerCollectors) {
  return {
    queueJobs: new Gauge({
      name: 'pingwatch_queue_jobs',
      help: 'Jobs in BullMQ queues by state',
      labelNames: ['queue', 'state'] as const,
      registers: [registry],
      async collect() {
        this.reset();
        for (const [queue, counts] of Object.entries(await collect.queueCounts())) {
          for (const [state, value] of Object.entries(counts)) this.set({ queue, state }, value);
        }
      },
    }),
    schedulerLag: new Gauge({
      name: 'pingwatch_scheduler_lag_seconds',
      help: 'How long the most overdue active monitor has been waiting for its check',
      registers: [registry],
      async collect() {
        this.set(await collect.schedulerLagSeconds());
      },
    }),
    openIncidents: new Gauge({
      name: 'pingwatch_open_incidents',
      help: 'Incidents that are not resolved yet',
      registers: [registry],
      async collect() {
        this.set(await collect.openIncidents());
      },
    }),
  };
}

/**
 * /metrics lives on its own port (9100), not on the public API port, so it is reachable
 * only inside the Docker or Kubernetes network where Prometheus runs.
 */
export function startMetricsServer(registry: Registry, port: number, host = '0.0.0.0'): Server {
  const server = createServer((req, res) => {
    if (req.url !== '/metrics') {
      res.writeHead(404).end();
      return;
    }
    registry
      .metrics()
      .then((body) => res.writeHead(200, { 'content-type': registry.contentType }).end(body))
      .catch(() => res.writeHead(500).end());
  });
  server.listen(port, host);
  return server;
}
