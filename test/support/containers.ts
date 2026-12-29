import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { RabbitMQContainer } from '@testcontainers/rabbitmq';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    postgresUrl: string;
    rabbitmqUrl: string;
  }
}

/** Поднимает настоящие PostgreSQL и RabbitMQ один раз на все тесты. */
export default async function setup(project: TestProject) {
  const [postgres, rabbitmq] = await Promise.all([
    new PostgreSqlContainer('postgres:18-alpine').start(),
    new RabbitMQContainer('rabbitmq:4-management-alpine').start(),
  ]);
  project.provide('postgresUrl', postgres.getConnectionUri());
  project.provide('rabbitmqUrl', rabbitmq.getAmqpUrl());

  return () => Promise.all([postgres.stop(), rabbitmq.stop()]);
}
