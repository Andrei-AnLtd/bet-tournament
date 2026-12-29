import { Logger } from '@nestjs/common';

/** Docker kills a container 10 seconds after asking it to stop. */
export const SHUTDOWN_LIMIT_MS = 8000;

/**
 * RabbitMQ does not even close connections while it is out of memory, so waiting for it could take forever.
 * Exiting early is safe: events that were not acknowledged return to the queue.
 */
export function limitShutdownTime(): void {
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, () => {
      setTimeout(() => {
        new Logger('Shutdown').error(
          'Could not stop in time, unfinished events return to the queue',
        );
        process.exit(1);
      }, SHUTDOWN_LIMIT_MS).unref(); // does not delay a normal shutdown
    });
  }
}
