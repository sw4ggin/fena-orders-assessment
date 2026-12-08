export interface LoopLogger {
  log(message: string): void;
  error(message: string, err: unknown): void;
}

/**
 * Runs `tick` every `intervalMs` until stopped.
 *
 * - Ticks never overlap: the next one is scheduled only after the previous one finishes.
 * - A failing tick is logged and the loop carries on (a DB blip must not kill the worker).
 * - `stop()` resolves after the tick in progress finishes, for a clean SIGTERM shutdown.
 *
 * Safe to run on many worker instances at once: each tick's work must be an idempotent,
 * conditional DB update or claim rows with FOR UPDATE SKIP LOCKED (see docs/DECISIONS.md §6).
 */
export class PollingLoop {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | undefined;
  private stopped = true;

  constructor(
    readonly name: string,
    private readonly intervalMs: number,
    private readonly tick: () => Promise<void>,
    private readonly logger: LoopLogger,
  ) {}

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.logger.log(`[${this.name}] started, every ${this.intervalMs}ms`);
    this.schedule(0);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.running;
    this.logger.log(`[${this.name}] stopped`);
  }

  private schedule(delayMs: number): void {
    this.timer = setTimeout(() => {
      this.running = this.runOnce().finally(() => {
        this.running = undefined;
        if (!this.stopped) this.schedule(this.intervalMs);
      });
    }, delayMs);
  }

  private async runOnce(): Promise<void> {
    try {
      await this.tick();
    } catch (err) {
      this.logger.error(`[${this.name}] tick failed`, err);
    }
  }
}
