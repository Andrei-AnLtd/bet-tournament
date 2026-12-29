import type { DataSource, EntityManager } from 'typeorm';
import { NoConnectionError } from './errors.js';

/**
 * The same as DataSource.transaction, but a failed connection has its own error type.
 * TypeORM marks only failed queries, so a connection error looks like a bug in the code.
 */
export async function runInTransaction<T>(
  dataSource: DataSource,
  work: (tx: EntityManager) => Promise<T>,
): Promise<T> {
  const runner = dataSource.createQueryRunner();
  try {
    await runner.connect().catch((error: Error) => {
      throw new NoConnectionError(error.message, { cause: error });
    });
    return await runner.manager.transaction(work);
  } finally {
    await runner.release();
  }
}
