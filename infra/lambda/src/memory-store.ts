import type { CallRecord, CallStore, ListPage, ListQuery } from "./types.ts";

/** In-memory store used by unit tests. List order matches the DynamoDB GSI: newest startedAt first. */
export class MemoryCallStore implements CallStore {
  private readonly items = new Map<string, CallRecord>();

  async create(record: CallRecord): Promise<"ok" | "exists"> {
    if (this.items.has(record.callId)) return "exists";
    this.items.set(record.callId, structuredClone(record));
    return "ok";
  }

  async get(callId: string): Promise<CallRecord | null> {
    const found = this.items.get(callId);
    return found ? structuredClone(found) : null;
  }

  async replace(
    expectedVersion: number,
    record: CallRecord,
  ): Promise<"ok" | "missing" | "conflict"> {
    const current = this.items.get(record.callId);
    if (!current) return "missing";
    if (current.version !== expectedVersion) return "conflict";
    this.items.set(record.callId, structuredClone(record));
    return "ok";
  }

  async list(query: ListQuery): Promise<ListPage> {
    const rows = [...this.items.values()].filter((record) => {
      if (record.extension !== query.extension) return false;
      if (query.from && record.startedAt < query.from) return false;
      if (query.to && record.startedAt > query.to) return false;
      return true;
    });
    rows.sort((a, b) => {
      if (a.startedAt !== b.startedAt) return a.startedAt < b.startedAt ? 1 : -1;
      if (a.callId !== b.callId) return a.callId < b.callId ? 1 : -1;
      return 0;
    });

    let start = 0;
    if (query.exclusiveStartKey) {
      const key = query.exclusiveStartKey;
      const index = rows.findIndex(
        (record) => record.callId === key.callId && record.startedAt === key.startedAt,
      );
      start = index === -1 ? rows.length : index + 1;
    }

    const page = rows.slice(start, start + query.limit).map((record) => structuredClone(record));
    const last = page[page.length - 1];
    const more = start + query.limit < rows.length;
    return {
      items: page,
      nextKey:
        more && last
          ? { callId: last.callId, extension: last.extension, startedAt: last.startedAt }
          : undefined,
    };
  }
}
