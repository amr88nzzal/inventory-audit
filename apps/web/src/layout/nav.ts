import type { Permission } from '@inventory/shared';
import type { IconName } from '../components/icons';

// عناصر القائمة: تُضاف هنا مع كل شاشة جديدة، وتظهر حسب الصلاحية فقط.
// Menu items: added here with each new screen, shown by permission only.
export interface NavItem {
  to: string;
  labelKey: string;
  permission?: Permission;
  icon: IconName;
}
export const NAV_ITEMS: readonly NavItem[] = [
  { to: '/', icon: 'home', labelKey: 'nav.home' },
  // الشروحات لكل الأدوار وضمن أول خمسة لتظهر في الشريط السفلي على الهاتف.
  // The guide is for every role and within the first five so it reaches the phone bottom bar.
  { to: '/guide', icon: 'guide', labelKey: 'nav.guide' },
  {
    to: '/warehouses',
    icon: 'warehouse',
    labelKey: 'nav.warehouses',
    permission: 'inventory.warehouse.read',
  },
  { to: '/items', icon: 'box', labelKey: 'nav.items', permission: 'inventory.item.read' },
  {
    to: '/pending-items',
    icon: 'pending',
    labelKey: 'nav.pendingItems',
    permission: 'inventory.pending_item.read',
  },
  { to: '/tasks', icon: 'tasks', labelKey: 'nav.tasks', permission: 'inventory.task.read' },
  { to: '/units', icon: 'units', labelKey: 'nav.units', permission: 'inventory.item.read' },
  {
    to: '/pos-sync',
    icon: 'import',
    labelKey: 'nav.posSync',
    permission: 'inventory.pos.sync',
  },
  {
    to: '/variance-settings',
    icon: 'variance',
    labelKey: 'nav.varianceSettings',
    permission: 'inventory.variance.configure',
  },
  { to: '/users', icon: 'users', labelKey: 'nav.users', permission: 'identity.user.read' },
  { to: '/roles', icon: 'shield', labelKey: 'nav.roles', permission: 'identity.role.read' },
  { to: '/audit-log', icon: 'audit', labelKey: 'nav.audit', permission: 'identity.audit.read' },
];
