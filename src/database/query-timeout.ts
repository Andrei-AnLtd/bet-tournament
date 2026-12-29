/** A live database cancels a slow query itself. */
export const STATEMENT_TIMEOUT_MS = 5000;

/** If there is no answer even after that, the database or the network hangs. */
const QUERY_TIMEOUT_MS = 6000;

/** The part of the pg client that is used here. */
interface PgClient {
  query(...args: unknown[]): unknown;
  end(): Promise<void>;
}

/**
 * Closes the connection if a query gets no answer in time. The query then fails, and the database
 * rolls back the open transaction.
 *
 * The query_timeout option of pg must not be used instead: it keeps the connection in use while
 * the query and its transaction are still open there. The next transaction in this connection
 * would then commit the first half of the previous one: a bet without its points.
 */
export function closeOnQueryTimeout(client: PgClient): void {
  const query = client.query.bind(client);
  client.query = async (...args) => {
    const timer = setTimeout(() => void client.end(), QUERY_TIMEOUT_MS);
    try {
      return await query(...args);
    } finally {
      clearTimeout(timer);
    }
  };
}
