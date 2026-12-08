import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PollingLoop } from './polling-loop';

const silent = { log: () => {}, error: () => {} };

describe('PollingLoop', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('never runs two ticks at the same time, even when a tick is slower than the interval', async () => {
    let active = 0;
    let maxActive = 0;
    const loop = new PollingLoop(
      'slow',
      10,
      async () => {
        active++;
        maxActive = Math.max(maxActive, active);
        await new Promise((r) => setTimeout(r, 50));
        active--;
      },
      silent,
    );

    loop.start();
    await vi.advanceTimersByTimeAsync(500);
    const stopping = loop.stop(); // a tick is mid-flight; let it finish
    await vi.advanceTimersByTimeAsync(50);
    await stopping;

    expect(maxActive).toBe(1);
  });

  it('keeps running after a tick throws', async () => {
    let calls = 0;
    const error = vi.fn();
    const loop = new PollingLoop(
      'flaky',
      10,
      async () => {
        calls++;
        if (calls === 1) throw new Error('db blip');
      },
      { log: () => {}, error },
    );

    loop.start();
    await vi.advanceTimersByTimeAsync(35);
    await loop.stop();

    expect(error).toHaveBeenCalledOnce();
    expect(calls).toBeGreaterThanOrEqual(3);
  });

  it('stop() waits for the tick in progress and schedules no more', async () => {
    let finished = false;
    let calls = 0;
    const loop = new PollingLoop(
      'graceful',
      10,
      async () => {
        calls++;
        await new Promise((r) => setTimeout(r, 100));
        finished = true;
      },
      silent,
    );

    loop.start();
    await vi.advanceTimersByTimeAsync(1); // first tick in progress
    const stopping = loop.stop();
    await vi.advanceTimersByTimeAsync(100);
    await stopping;

    expect(finished).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toBe(1);
  });
});
