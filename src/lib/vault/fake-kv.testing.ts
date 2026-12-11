/**
 * In-memory stand-in for the two things the Vault write fence keeps in KV: owner leases
 * (`SET NX` + compare-and-delete) and per-owner deletion epochs (plain `SET` / `GET`).
 * Tests only; nothing in production imports this.
 */
const EPOCH_PREFIX = 'vault:delete-epoch:';

export const fakeKv = {
  leases: new Map<string, string>(),
  epochs: new Map<string, string>(),
  failLease: false,
  failEpochRead: false,
  failEpochWrite: false,
  reset() {
    this.leases.clear();
    this.epochs.clear();
    this.failLease = false;
    this.failEpochRead = false;
    this.failEpochWrite = false;
  },
  kv: {
    async set(key: string, value: string) {
      if (key.startsWith(EPOCH_PREFIX)) {
        if (fakeKv.failEpochWrite) throw new Error('kv down');
        fakeKv.epochs.set(key, value);
        return 'OK';
      }
      if (fakeKv.failLease) throw new Error('kv down');
      if (fakeKv.leases.has(key)) return null;
      fakeKv.leases.set(key, value);
      return 'OK';
    },
    async get(key: string) {
      if (fakeKv.failEpochRead) throw new Error('kv down');
      return fakeKv.epochs.get(key) ?? null;
    },
    async eval(_lua: string, [key]: string[], [owner]: string[]) {
      return Number(fakeKv.leases.get(key) === owner && fakeKv.leases.delete(key));
    },
  },
};
