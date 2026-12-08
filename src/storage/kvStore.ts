import { buildPreset } from '../engine/presets';
import type { AuditEntry } from '../schemas/decisions';
import type { StorageBackend } from '../schemas/telemetry';
import type { PersistedState, StateStore } from './store';

const STATE_KEY = 'greenhouse:state';
const AUDIT_KEY = 'greenhouse:audit';
const MAX_AUDIT_ENTRIES = 200;

function createInitialState(backend: StorageBackend): {
  state: PersistedState;
  seedAudit: AuditEntry;
} {
  const preset = buildPreset('IMPORT_RESTART_BREACH', backend);
  const nowIso = new Date().toISOString();
  const state: PersistedState = {
    site: preset.site,
    envelope: preset.envelope,
    proposals: [],
  };
  const seedAudit: AuditEntry = {
    id: `aud_${crypto.randomUUID().slice(0, 8)}`,
    timestamp: nowIso,
    event_type: 'SCENARIO_SWITCHED',
    actor_role: 'system_init',
    scenario_id: 'IMPORT_RESTART_BREACH',
    proposal_id: null,
    http_status: 200,
    summary: `Initialized default scenario IMPORT_RESTART_BREACH (${backend}).`,
    reason_codes: [],
  };
  return { state, seedAudit };
}

export class KvStateStore implements StateStore {
  readonly backend: StorageBackend = 'cloudflare_kv';

  constructor(private readonly kv: KVNamespace) {}

  async getState(): Promise<PersistedState> {
    const existing = await this.kv.get<PersistedState>(STATE_KEY, 'json');
    if (existing) {
      return existing;
    }
    const { state, seedAudit } = createInitialState(this.backend);
    await this.kv.put(STATE_KEY, JSON.stringify(state));
    const existingAudit = await this.kv.get<AuditEntry[]>(AUDIT_KEY, 'json');
    if (!existingAudit || existingAudit.length === 0) {
      await this.kv.put(AUDIT_KEY, JSON.stringify([seedAudit]));
    }
    return state;
  }

  async saveState(state: PersistedState): Promise<void> {
    await this.kv.put(STATE_KEY, JSON.stringify(state));
  }

  async addAudit(entry: AuditEntry): Promise<void> {
    const current = (await this.kv.get<AuditEntry[]>(AUDIT_KEY, 'json')) ?? [];
    const next = [entry, ...current].slice(0, MAX_AUDIT_ENTRIES);
    await this.kv.put(AUDIT_KEY, JSON.stringify(next));
  }

  async getAudit(limit = 50): Promise<AuditEntry[]> {
    const current = (await this.kv.get<AuditEntry[]>(AUDIT_KEY, 'json')) ?? [];
    return current.slice(0, Math.max(1, Math.min(limit, MAX_AUDIT_ENTRIES)));
  }

  async clearAudit(): Promise<void> {
    await this.kv.put(AUDIT_KEY, JSON.stringify([]));
  }
}

export class InMemoryStateStore implements StateStore {
  readonly backend: StorageBackend = 'in_memory';
  private state: PersistedState | null = null;
  private audit: AuditEntry[] | null = null;

  private ensureInitialized(): void {
    if (this.state === null || this.audit === null) {
      const { state, seedAudit } = createInitialState(this.backend);
      this.state = this.state ?? state;
      this.audit = this.audit ?? [seedAudit];
    }
  }

  async getState(): Promise<PersistedState> {
    this.ensureInitialized();
    return structuredClone(this.state!);
  }

  async saveState(state: PersistedState): Promise<void> {
    this.ensureInitialized();
    this.state = structuredClone(state);
  }

  async addAudit(entry: AuditEntry): Promise<void> {
    this.ensureInitialized();
    this.audit = [structuredClone(entry), ...this.audit!].slice(0, MAX_AUDIT_ENTRIES);
  }

  async getAudit(limit = 50): Promise<AuditEntry[]> {
    this.ensureInitialized();
    const bounded = Math.max(1, Math.min(limit, MAX_AUDIT_ENTRIES));
    return structuredClone(this.audit!.slice(0, bounded));
  }

  async clearAudit(): Promise<void> {
    this.audit = [];
  }
}

export const defaultMemoryStore = new InMemoryStateStore();

export function createInMemoryStore(): StateStore {
  return new InMemoryStateStore();
}

export function resolveStore(kv?: KVNamespace, override?: StateStore): StateStore {
  if (override) return override;
  if (kv) return new KvStateStore(kv);
  return defaultMemoryStore;
}
