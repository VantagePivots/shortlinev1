// The passes of a worker that takes queued work one item at a time: the automations' runs and the mail. Every pass,
// however it was started (the poll, `nudge`, `drain`), is the one promise the runner holds, so a process works one item
// at a time, and `stop()` waits for it. A pass never rejects: a step that throws (the database is not there) ends the pass
// and is handed to `failed`, and the next poll tries again.

/** What one step did: took an item and it counts toward the pass's answer, took one that does not, or found none. */
export type Step = 'counted' | 'uncounted' | 'none';

export class Passes {
  private pass: Promise<number> | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  /** Set while `stop` waits: the pass ends once the item in hand is done. */
  private halting = false;
  /** A nudge came while a pass was going: the pass looks once more before it ends, so an item queued as it ends is not left for the poll. */
  private nudged = false;

  /** `step` takes and does one item; `failed` is told why a step threw. */
  constructor(private readonly step: () => Promise<Step>, private readonly failed: (err: unknown) => void) {}

  /** Whether `start` was called and `stop` was not. */
  get started(): boolean {
    return this.timer !== null;
  }

  /** Steps until none is left to take; answers how many counted. A call while a pass is going joins that pass. */
  drain(): Promise<number> {
    if (this.pass) return this.pass;
    const pass = this.loop().finally(() => {
      this.pass = null;
      // A nudge between the pass's last look and its end starts the next pass.
      if (this.nudged) {
        this.nudged = false;
        this.nudge();
      }
    });
    this.pass = pass;
    return pass;
  }

  /** Work was queued in this process: a pass starts now, unless one is going or the runner is not started. */
  nudge(): void {
    if (!this.started) return;
    if (this.pass) this.nudged = true;
    else void this.drain();
  }

  /**
   * A pass every `pollMs`, and one at once, for what is waiting when it starts. The timer never keeps the process up.
   * `poke` is what the timer and the start call: the owner's own `nudge`, so a worker is nudged the one way whoever does it.
   */
  start(pollMs: number, poke: () => void): void {
    if (this.timer) return;
    this.timer = setInterval(poke, pollMs);
    this.timer.unref();
    poke();
  }

  /** No pass starts by itself any more; resolves once the item in hand, if any, is done. */
  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    const pass = this.pass;
    if (!pass) return;
    this.halting = true;
    try {
      await pass;
    } finally {
      this.halting = false;
    }
  }

  private async loop(): Promise<number> {
    let counted = 0;
    while (!this.halting) {
      // A nudge from here on may be for an item this look does not see.
      this.nudged = false;
      let did: Step;
      try {
        did = await this.step();
      } catch (err) {
        this.failed(err);
        break;
      }
      if (did === 'counted') counted += 1;
      else if (did === 'none' && !this.nudged) break;
    }
    return counted;
  }
}
