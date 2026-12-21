import { request } from "./api";
import { readStored, storeValue, type Block } from "./workspace";

type Draft = { version?: number; value: string; base: string; status: string; error?: string };
type Write = (id: string, data: Record<string, unknown>) => Promise<Block>;

// One queue per document orders autosaves and preserves keystrokes arriving during a save.
export class Drafts {
  private entries: Record<string, Draft>;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private listeners = new Set<() => void>();
  private version = 0;
  private savingId = "";
  epoch = 0;
  constructor(
    private key: string,
    private update: (b: Block) => void,
    private write: Write,
  ) {
    this.entries = readStored<Record<string, Draft>>(key, true) || {};
  }
  static forDocument(user: string, id: string, update: (b: Block) => void) {
    return new Drafts(
      "scribe:drafts:" + encodeURIComponent(user) + ":" + id,
      update,
      (block, data) => request<Block>("/api/documents/" + id + "/blocks/" + block, "PATCH", data),
    );
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  snapshot = () => this.version;
  private changed() {
    this.version++;
    storeValue(this.key, this.pending ? this.entries : null, true);
    this.listeners.forEach((fn) => fn());
  }
  get pending() {
    return Object.keys(this.entries).length > 0;
  }
  get saving() {
    return !!this.savingId;
  }
  get error() {
    return Object.entries(this.entries).find(([, v]) => v.error);
  }
  draft(id: string) {
    return this.entries[id];
  }
  edit(block: Block, value: string) {
    const d = this.entries[block.id] || {
      base: block.target,
      version: block.version,
      status: block.status,
      value,
    };
    if (value === d.base && this.savingId !== block.id) delete this.entries[block.id];
    else this.entries[block.id] = { ...d, value };
    this.changed();
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      void this.flush();
    }, 650);
  }
  dispose() {
    clearTimeout(this.timer);
  }
  flush(): Promise<boolean> {
    clearTimeout(this.timer);
    const save = this.queue.then(async () => {
      let ok = true;
      for (const id of Object.keys(this.entries)) {
        let d = this.entries[id];
        while (d) {
          if (d.error) {
            ok = false;
            break;
          }
          const sent = { ...d };
          this.savingId = id;
          this.epoch++;
          this.changed();
          try {
            const block = await this.write(id, {
              action: "edit",
              target: sent.value,
              base_target: sent.base,
              base_version: sent.version,
              base_status: sent.status,
            });
            this.update(block);
            const current = this.entries[id];
            if (current?.value === block.target) delete this.entries[id];
            else if (current)
              this.entries[id] = {
                ...current,
                base: block.target,
                version: block.version,
                status: block.status,
              };
          } catch (err) {
            if (this.entries[id]) this.entries[id].error = (err as Error).message;
            ok = false;
            break;
          } finally {
            this.savingId = "";
            this.epoch++;
            this.changed();
          }
          d = this.entries[id];
        }
      }
      return ok && !this.pending;
    });
    this.queue = save.catch(() => false);
    return save;
  }
  retry(block: Block) {
    const d = this.entries[block.id];
    if (d) {
      this.entries[block.id] = {
        ...d,
        base: block.target,
        version: block.version,
        status: block.status,
        error: undefined,
      };
      this.changed();
    }
    return this.flush();
  }
  discard(id: string) {
    delete this.entries[id];
    this.changed();
  }
}
