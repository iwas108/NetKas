import type { Context } from 'hono';
import type { ActorRole, AppEnv, HumanRole } from '../types';

export const VALID_ROLES = ['ai_agent', 'A1_crop_manager', 'A2_energy_manager'] as const;
export const HUMAN_ROLES = ['A1_crop_manager', 'A2_energy_manager'] as const;

export function extractActorRole(raw: string | undefined): ActorRole | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  return (VALID_ROLES as readonly string[]).includes(trimmed) ? (trimmed as ActorRole) : null;
}

export function isHumanRole(role: ActorRole): role is HumanRole {
  return (HUMAN_ROLES as readonly string[]).includes(role);
}

export function getRoleFromContext(c: Context<AppEnv>): ActorRole | null {
  const role = extractActorRole(c.req.header('X-Role'));
  if (role) {
    c.set('role', role);
  }
  return role;
}

export function makeAuditId(): string {
  return `aud_${crypto.randomUUID().slice(0, 8)}`;
}

export function makeProposalId(): string {
  return `prop_${crypto.randomUUID().slice(0, 8)}`;
}
