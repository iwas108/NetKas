import type { AuditEntry, StoredProposal } from '../schemas/decisions';
import type { GridEnvelope } from '../schemas/grid';
import type { SiteState, StorageBackend } from '../schemas/telemetry';

export interface PersistedState {
  site: SiteState;
  envelope: GridEnvelope;
  proposals: StoredProposal[];
}

export interface StateStore {
  readonly backend: StorageBackend;
  getState(): Promise<PersistedState>;
  saveState(state: PersistedState): Promise<void>;
  addAudit(entry: AuditEntry): Promise<void>;
  getAudit(limit?: number): Promise<AuditEntry[]>;
  clearAudit(): Promise<void>;
}
