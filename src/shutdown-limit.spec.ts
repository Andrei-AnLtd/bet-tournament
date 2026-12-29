import { Logger } from '@nestjs/common';
import { limitShutdownTime, SHUTDOWN_LIMIT_MS } from './shutdown-limit.js';

it.each(['SIGTERM', 'SIGINT'] as const)('exits if %s did not stop the service', (signal) => {
  vi.useFakeTimers();
  vi.spyOn(Logger.prototype, 'error').mockReturnValue();
  const exit = vi.spyOn(process, 'exit').mockReturnValue(undefined as never);
  const once = vi.spyOn(process, 'once').mockReturnThis();
  limitShutdownTime();
  const onSignal = once.mock.calls.find(([event]) => event === signal)?.[1] as () => void;

  vi.advanceTimersByTime(SHUTDOWN_LIMIT_MS * 2);
  expect(exit).not.toHaveBeenCalled(); // nobody asked to stop yet

  onSignal();
  vi.advanceTimersByTime(SHUTDOWN_LIMIT_MS - 1);
  expect(exit).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(exit).toHaveBeenCalledWith(1);
  vi.useRealTimers();
});
