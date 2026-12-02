import type { Permission } from '@inventory/shared';

// عناصر القائمة: تُضاف هنا مع كل شاشة جديدة، وتظهر حسب الصلاحية فقط.
// Menu items: added here with each new screen, shown by permission only.
export interface NavItem {
  to: string;
  labelKey: string;
  permission?: Permission;
}
export const NAV_ITEMS: readonly NavItem[] = [
  { to: '/', labelKey: 'nav.home' },
  { to: '/warehouses', labelKey: 'nav.warehouses', permission: 'inventory.warehouse.read' },
  { to: '/items', labelKey: 'nav.items', permission: 'inventory.item.read' },
  {
    to: '/pending-items',
    labelKey: 'nav.pendingItems',
    permission: 'inventory.pending_item.read',
  },
  { to: '/tasks', labelKey: 'nav.tasks', permission: 'inventory.task.read' },
  {
    to: '/variance-settings',
    labelKey: 'nav.varianceSettings',
    permission: 'inventory.variance.configure',
  },
  { to: '/users', labelKey: 'nav.users', permission: 'identity.user.read' },
  { to: '/roles', labelKey: 'nav.roles', permission: 'identity.role.read' },
  { to: '/audit-log', labelKey: 'nav.audit', permission: 'identity.audit.read' },
];
