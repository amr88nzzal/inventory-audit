import { PERMISSIONS } from '@inventory/shared';
import type { Permission } from '@inventory/shared';

// تجميع كتالوج الصلاحيات للعرض: الوحدة ← المورد ← الأفعال، بترتيب الكتالوج نفسه.
// Groups the permission catalog for display: module → resource → actions, in catalog order.
export interface ActionNode {
  action: string;
  permission: Permission;
}
export interface ResourceNode {
  resource: string;
  actions: ActionNode[];
}
export interface ModuleNode {
  module: string;
  resources: ResourceNode[];
}

export const splitPermission = (
  p: string,
): { module: string; resource: string; action: string } => {
  const [module = '', resource = '', ...rest] = p.split('.');
  return { module, resource, action: rest.join('.') };
};

export const groupPermissions = (list: readonly Permission[] = PERMISSIONS): ModuleNode[] => {
  const modules: ModuleNode[] = [];
  for (const permission of list) {
    const { module, resource, action } = splitPermission(permission);
    let m = modules.find((x) => x.module === module);
    if (!m) modules.push((m = { module, resources: [] }));
    let r = m.resources.find((x) => x.resource === resource);
    if (!r) m.resources.push((r = { resource, actions: [] }));
    r.actions.push({ action, permission });
  }
  return modules;
};

// صلاحيات مختارة دون «القراءة» لمواردها: تعمل لكن الشاشة المقابلة لن تُعرض لصاحبها.
// Picked permissions without the resource's "read": they work, but the matching screen will not show for their holder.
export const missingRead = (picked: ReadonlySet<string>): string[] => {
  const out: string[] = [];
  for (const m of groupPermissions())
    for (const r of m.resources) {
      const read = r.actions.find((a) => a.action === 'read');
      if (!read || picked.has(read.permission)) continue;
      if (r.actions.some((a) => picked.has(a.permission))) out.push(`${m.module}.${r.resource}`);
    }
  return out;
};

export const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean =>
  a.size === b.size && [...a].every((x) => b.has(x));

export const diffSets = (
  before: ReadonlySet<string>,
  after: ReadonlySet<string>,
): { added: string[]; removed: string[] } => ({
  added: [...after].filter((x) => !before.has(x)).sort(),
  removed: [...before].filter((x) => !after.has(x)).sort(),
});
