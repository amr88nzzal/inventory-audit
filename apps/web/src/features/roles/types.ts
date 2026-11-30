import type { Permission } from '@inventory/shared';

export interface Role {
  id: string;
  code: string | null;
  name: string;
  description: string | null;
  isSystem: boolean;
  version: number;
  permissions: Permission[];
  userCount: number;
}

export const ROLE_ERRORS = {
  ROLE_NAME_TAKEN: 'roles.nameTaken',
  ROLE_IMMUTABLE: 'roles.immutable',
  ROLE_IN_USE: 'roles.inUse',
  VERSION_CONFLICT: 'roles.versionConflict',
  PERMISSION_ESCALATION: 'roles.escalation',
  NOT_FOUND: 'roles.notFound',
  FORBIDDEN: 'common.forbidden',
};
