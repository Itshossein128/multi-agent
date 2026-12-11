/** Serialize writes per record. Each job sends a full snapshot, so a newer
 * queued edit can replace any intermediate snapshots that haven't started. */
export class RegistryWrites {
  private latest = new Map<string, () => Promise<unknown>>();
  private running = new Map<string, Promise<void>>();

  enqueue(key: string, write: () => Promise<unknown>) {
    this.latest.set(key, write);
    return this.drain(key);
  }

  private drain(key: string): Promise<void> {
    const active = this.running.get(key);
    if (active) return active;
    const job = (async () => {
      try {
        while (this.latest.has(key)) {
          const write = this.latest.get(key)!;
          try {
            await write();
          } catch (error) {
            // An intermediate snapshot may be temporarily invalid while typing.
            if (this.latest.get(key) === write) throw error;
          }
          if (this.latest.get(key) === write) this.latest.delete(key);
        }
      } finally {
        this.running.delete(key);
      }
    })();
    this.running.set(key, job);
    return job;
  }

  async flush(prefix = "") {
    await Promise.all([...this.latest.keys()].filter(key => key.startsWith(prefix)).map((key) => this.drain(key)));
  }

  // Navigation discards unsaved edits. Do not retry invalid drafts in a new workflow.
  async leave() {
    await Promise.allSettled([...this.running.values()]);
    this.latest.clear();
  }

  async settle(key: string) {
    await Promise.allSettled([this.running.get(key)]);
  }

  discard(key: string) {
    this.latest.delete(key);
  }
}
