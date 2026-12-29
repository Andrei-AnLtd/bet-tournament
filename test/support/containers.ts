import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { RabbitMQContainer } from '@testcontainers/rabbitmq';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    postgresUrl: string;
    rabbitmqUrl: string;
    rabbitmqContainerId: string;
  }
}

// In Docker Desktop on Windows, new connections via localhost (IPv6) sometimes hang.
const viaIpv4 = (url: string) => url.replace('localhost', '127.0.0.1');

/** Starts real PostgreSQL and RabbitMQ once for all tests. */
export default async function setup(project: TestProject) {
  const [postgres, rabbitmq] = await Promise.all([
    new PostgreSqlContainer('postgres:18-alpine').start(),
    new RabbitMQContainer('rabbitmq:4-management-alpine').start(),
  ]);
  project.provide('postgresUrl', viaIpv4(postgres.getConnectionUri()));
  project.provide('rabbitmqUrl', viaIpv4(rabbitmq.getAmqpUrl()));
  project.provide('rabbitmqContainerId', rabbitmq.getId());

  return () => Promise.all([postgres.stop(), rabbitmq.stop()]);
}
