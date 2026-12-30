/**
 * What the inbox's and the outbox's workers share: rows are claimed as there is room for them and worked on side by side,
 * so one that waits on DingTalk holds up no other. Each that ends makes room, and may be what the next was waiting for.
 */
export class DingTalkPool<Row> {
  private readonly working = new Set<Promise<void>>();
  private claiming?: Promise<void>;
  private again = false;
  private stopped = false;

  constructor(
    private readonly size: number,
    private readonly claim: (limit: number) => Promise<Row[]>,
    private readonly work: (row: Row) => Promise<void>,
    private readonly failed: (error: unknown) => void,
  ) {}

  /** Look for work now, or once more right after the look in progress. */
  kick(): void {
    if (this.stopped) return;
    if (this.claiming) {
      this.again = true;
      return;
    }
    this.claiming = this.fill().catch(this.failed).finally(() => {
      this.claiming = undefined;
    });
  }

  private async fill(): Promise<void> {
    do {
      this.again = false;
      const room = this.size - this.working.size;
      if (room <= 0) return;
      for (const row of await this.claim(room)) {
        const work: Promise<void> = this.work(row).catch(this.failed).finally(() => {
          this.working.delete(work);
          this.kick();
        });
        this.working.add(work);
      }
    } while (this.again && !this.stopped);
  }

  /** Claim nothing more, and wait for what is in hand. */
  async stop(): Promise<void> {
    this.stopped = true;
    await this.claiming;
    await Promise.all(this.working);
  }
}
