/**
 * Decides whether to restart core after it exits. It allows a few quick restarts in a row; a
 * core that then stays up for a while earns the budget back. Pure apart from the clock, so the
 * crash loop behaviour is tested without Electron.
 */
export class RestartPolicy {
  private failures = 0
  private readyAt: number | null = null

  constructor(
    private readonly options: { maxRestarts: number; delayMs: number; healthyAfterMs: number },
    private readonly now: () => number = () => Date.now()
  ) {}

  /** Core answered its first ping. */
  ready(): void {
    this.readyAt = this.now()
  }

  /** Core went away. Returns how long to wait before restarting it, or null to give up. */
  exited(): number | null {
    if (this.readyAt !== null && this.now() - this.readyAt >= this.options.healthyAfterMs) {
      this.failures = 0
    }
    this.readyAt = null
    if (this.failures >= this.options.maxRestarts) {
      return null
    }
    this.failures += 1
    return this.options.delayMs
  }

  /** The user asked for a fresh start, e.g. after the app gave up. */
  reset(): void {
    this.failures = 0
  }
}
