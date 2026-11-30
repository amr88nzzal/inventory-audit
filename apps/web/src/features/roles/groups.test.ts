import { PERMISSIONS } from '@inventory/shared';
import type { Permission } from '@inventory/shared';
import { describe, expect, it } from 'vitest';
import ar from '../../i18n/ar.json';
import en from '../../i18n/en.json';
import { diffSets, groupPermissions, missingRead, sameSet, splitPermission } from './groups';

const at = (o: unknown, path: string[]): unknown =>
  path.reduce<unknown>((acc, k) => (acc as Record<string, unknown> | undefined)?.[k], o);

describe('groupPermissions', () => {
  it('covers the whole catalog exactly once, in catalog order', () => {
    const flat = groupPermissions().flatMap((m) =>
      m.resources.flatMap((r) => r.actions.map((a) => a.permission)),
    );
    expect(flat).toEqual([...PERMISSIONS]);
  });

  it('groups by module then resource', () => {
    const g = groupPermissions([
      'a.b.read',
      'a.b.update',
      'a.c.read',
      'd.e.read_all',
    ] as unknown as Permission[]);
    expect(g.map((m) => m.module)).toEqual(['a', 'd']);
    expect(g[0]!.resources.map((r) => [r.resource, r.actions.map((x) => x.action)])).toEqual([
      ['b', ['read', 'update']],
      ['c', ['read']],
    ]);
  });

  it('splits an action that contains underscores intact', () => {
    expect(splitPermission('inventory.task.read_all')).toEqual({
      module: 'inventory',
      resource: 'task',
      action: 'read_all',
    });
  });
});

// كل صلاحية (وكل وحدة ومورد وفعل) يجب أن تكون لها ترجمة، وإلا ظهر المفتاح الخام للمستخدم.
// Every permission (and module, resource, action) needs a label, or the raw key would show to the user.
describe.each([
  ['ar', ar],
  ['en', en],
])('labels (%s)', (_name, tree) => {
  it('has a label for every module, resource, action and a description for every permission', () => {
    const missing: string[] = [];
    for (const p of PERMISSIONS) {
      const { module, resource, action } = splitPermission(p);
      for (const path of [
        ['perm', 'module', module],
        ['perm', 'resource', resource],
        ['perm', 'action', action],
        ['perm', 'desc', module, resource, action],
      ])
        if (typeof at(tree, path) !== 'string') missing.push(path.join('.'));
    }
    expect(missing).toEqual([]);
  });
});

describe('missingRead', () => {
  it('flags resources with a granted action but no read', () => {
    expect(missingRead(new Set(['inventory.item.update']))).toEqual(['inventory.item']);
    expect(missingRead(new Set(['inventory.item.update', 'inventory.item.read']))).toEqual([]);
    expect(missingRead(new Set())).toEqual([]);
  });

  it('ignores resources that have no read action', () => {
    expect(missingRead(new Set(['inventory.file.upload']))).toEqual(['inventory.file']);
  });
});

describe('set helpers', () => {
  it('compares and diffs sets', () => {
    expect(sameSet(new Set(['a', 'b']), new Set(['b', 'a']))).toBe(true);
    expect(sameSet(new Set(['a']), new Set(['a', 'b']))).toBe(false);
    expect(diffSets(new Set(['a', 'b']), new Set(['b', 'c']))).toEqual({
      added: ['c'],
      removed: ['a'],
    });
  });
});
