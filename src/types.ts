export type ActorRole = 'ai_agent' | 'A1_crop_manager' | 'A2_energy_manager';
export type HumanRole = 'A1_crop_manager' | 'A2_energy_manager';

export interface Bindings {
  GREENHOUSE_KV?: KVNamespace;
}

export interface Variables {
  role?: ActorRole;
}

export interface AppEnv {
  Bindings: Bindings;
  Variables: Variables;
}
