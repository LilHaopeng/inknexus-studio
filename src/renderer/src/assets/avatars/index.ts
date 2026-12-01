import coordinator_m1 from './coordinator-m1.svg?url';
import coordinator_m2 from './coordinator-m2.svg?url';
import coordinator_m3 from './coordinator-m3.svg?url';
import coordinator_f1 from './coordinator-f1.svg?url';
import coordinator_f2 from './coordinator-f2.svg?url';
import coordinator_f3 from './coordinator-f3.svg?url';
import writer_m1 from './writer-m1.svg?url';
import writer_m2 from './writer-m2.svg?url';
import writer_m3 from './writer-m3.svg?url';
import writer_f1 from './writer-f1.svg?url';
import writer_f2 from './writer-f2.svg?url';
import writer_f3 from './writer-f3.svg?url';
import reviewer_m1 from './reviewer-m1.svg?url';
import reviewer_m2 from './reviewer-m2.svg?url';
import reviewer_m3 from './reviewer-m3.svg?url';
import reviewer_f1 from './reviewer-f1.svg?url';
import reviewer_f2 from './reviewer-f2.svg?url';
import reviewer_f3 from './reviewer-f3.svg?url';
import architect_m1 from './architect-m1.svg?url';
import architect_m2 from './architect-m2.svg?url';
import architect_m3 from './architect-m3.svg?url';
import architect_f1 from './architect-f1.svg?url';
import architect_f2 from './architect-f2.svg?url';
import architect_f3 from './architect-f3.svg?url';

export type AvatarRoleKey = 'coordinator' | 'writer' | 'reviewer' | 'architect';

export interface RoleAvatarEntry {
  id: string;
  role: AvatarRoleKey;
  gender: 'm' | 'f';
  label: string;
  src: string;
}

export const ROLE_AVATARS: RoleAvatarEntry[] = [
  { id: 'coordinator-m1', role: 'coordinator', gender: 'm', label: '总管男生1', src: coordinator_m1 },
  { id: 'coordinator-m2', role: 'coordinator', gender: 'm', label: '总管男生2', src: coordinator_m2 },
  { id: 'coordinator-m3', role: 'coordinator', gender: 'm', label: '总管男生3', src: coordinator_m3 },
  { id: 'coordinator-f1', role: 'coordinator', gender: 'f', label: '总管女生1', src: coordinator_f1 },
  { id: 'coordinator-f2', role: 'coordinator', gender: 'f', label: '总管女生2', src: coordinator_f2 },
  { id: 'coordinator-f3', role: 'coordinator', gender: 'f', label: '总管女生3', src: coordinator_f3 },
  { id: 'writer-m1', role: 'writer', gender: 'm', label: '作者男生1', src: writer_m1 },
  { id: 'writer-m2', role: 'writer', gender: 'm', label: '作者男生2', src: writer_m2 },
  { id: 'writer-m3', role: 'writer', gender: 'm', label: '作者男生3', src: writer_m3 },
  { id: 'writer-f1', role: 'writer', gender: 'f', label: '作者女生1', src: writer_f1 },
  { id: 'writer-f2', role: 'writer', gender: 'f', label: '作者女生2', src: writer_f2 },
  { id: 'writer-f3', role: 'writer', gender: 'f', label: '作者女生3', src: writer_f3 },
  { id: 'reviewer-m1', role: 'reviewer', gender: 'm', label: '审查男生1', src: reviewer_m1 },
  { id: 'reviewer-m2', role: 'reviewer', gender: 'm', label: '审查男生2', src: reviewer_m2 },
  { id: 'reviewer-m3', role: 'reviewer', gender: 'm', label: '审查男生3', src: reviewer_m3 },
  { id: 'reviewer-f1', role: 'reviewer', gender: 'f', label: '审查女生1', src: reviewer_f1 },
  { id: 'reviewer-f2', role: 'reviewer', gender: 'f', label: '审查女生2', src: reviewer_f2 },
  { id: 'reviewer-f3', role: 'reviewer', gender: 'f', label: '审查女生3', src: reviewer_f3 },
  { id: 'architect-m1', role: 'architect', gender: 'm', label: '策划男生1', src: architect_m1 },
  { id: 'architect-m2', role: 'architect', gender: 'm', label: '策划男生2', src: architect_m2 },
  { id: 'architect-m3', role: 'architect', gender: 'm', label: '策划男生3', src: architect_m3 },
  { id: 'architect-f1', role: 'architect', gender: 'f', label: '策划女生1', src: architect_f1 },
  { id: 'architect-f2', role: 'architect', gender: 'f', label: '策划女生2', src: architect_f2 },
  { id: 'architect-f3', role: 'architect', gender: 'f', label: '策划女生3', src: architect_f3 },
];

const ROLE_ALIASES: Record<string, AvatarRoleKey> = {
  coordinator: 'coordinator',
  director: 'coordinator',
  'main-controller': 'coordinator',
  writer: 'writer',
  author: 'writer',
  reviewer: 'reviewer',
  reviewer1: 'reviewer',
  reviewer2: 'reviewer',
  architect: 'architect',
  'world-architect': 'architect',
  'outline-architect': 'architect',
};

function resolveRole(role?: string): AvatarRoleKey | undefined {
  if (!role) return undefined;
  return ROLE_ALIASES[role.trim().toLowerCase()];
}

export function getAvatarUrl(avatarId?: string, fallbackRole?: string): string {
  const avatar = avatarId && ROLE_AVATARS.find((entry) => entry.id === avatarId);
  if (avatar) return avatar.src;

  const role = resolveRole(fallbackRole) ?? resolveRole(avatarId);
  return ROLE_AVATARS.find((entry) => entry.role === role)?.src ?? ROLE_AVATARS[0].src;
}

export function pickRandomAvatarForRole(role: string, excludeIds: string[] = []): RoleAvatarEntry {
  const resolvedRole = resolveRole(role) ?? 'coordinator';
  const roleAvatars = ROLE_AVATARS.filter((entry) => entry.role === resolvedRole);
  const available = roleAvatars.filter((entry) => !excludeIds.includes(entry.id));
  const candidates = available.length > 0 ? available : roleAvatars;
  return candidates[Math.floor(Math.random() * candidates.length)] ?? ROLE_AVATARS[0];
}
