import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, inject, vi } from 'vitest';

const NORMAL_LIMIT = '0.6';

/** Makes RabbitMQ believe that it is out of memory, as during a peak load. */
export async function setMemoryAlarm(on: boolean): Promise<void> {
  const rabbitmqctl = (...args: string[]) =>
    promisify(execFile)('docker', [
      'exec',
      inject('rabbitmqContainerId'),
      'rabbitmqctl',
      '--quiet',
      ...args,
    ]);
  await rabbitmqctl('set_vm_memory_high_watermark', on ? '0.0001' : NORMAL_LIMIT);
  await vi.waitFor(
    async () => {
      const { stdout } = await rabbitmqctl('eval', 'rabbit_alarm:get_alarms().');
      expect(stdout.includes('memory')).toBe(on);
    },
    { timeout: 20_000, interval: 500 },
  );
}
