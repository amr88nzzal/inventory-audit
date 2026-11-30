import {
  Alert,
  Button,
  Card,
  Group,
  MultiSelect,
  Skeleton,
  Stack,
  Text,
  Title,
} from '@mantine/core';
import { setUserRolesSchema, setUserWarehousesSchema } from '@inventory/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import { errorKey } from '../../api/errors';
import { usePermission } from '../../auth/AuthProvider';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { useWarehouseOptions } from '../tasks/useWarehouseOptions';
import { USER_ERRORS } from './types';
import type { User } from './types';

interface Role {
  id: string;
  name: string;
}
const ACCESS_ERRORS = {
  ...USER_ERRORS,
  SCOPE_RESTRICTED: 'users.scopeRestricted',
};
const sameSet = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((x) => b.includes(x));

// الأدوار: تحدد ما يستطيع المستخدم فعله. الخادم يرفض منح ما لا تملكه أنت ويحمي آخر مدير.
// Roles decide what the user can do. The server refuses granting what you do not hold and protects the last admin.
export const UserRolesCard = ({ user }: { user: User }) => {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const canAssign = usePermission('identity.user.assign_role');
  const roles = useQuery({
    queryKey: ['roles', 'options'],
    queryFn: async () => (await api.get<Role[]>('/roles')).data,
    enabled: canAssign,
    staleTime: 60_000,
  });
  const [picked, setPicked] = useState<string[]>(user.roles.map((r) => r.id));
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setPicked(user.roles.map((r) => r.id)), [user.roles]);
  const save = useMutation({
    mutationFn: (roleIds: string[]) => api.put(`/users/${user.id}/roles`, { roleIds }),
  });

  const submit = async (): Promise<void> => {
    setError(null);
    const body = { roleIds: picked };
    if (!setUserRolesSchema.safeParse(body).success) {
      setError('users.invalid');
      return;
    }
    try {
      await save.mutateAsync(picked);
      await qc.invalidateQueries({ queryKey: ['user', user.id] });
      await qc.invalidateQueries({ queryKey: ['users'] });
    } catch (e) {
      setError(errorKey(e, ACCESS_ERRORS));
    }
  };

  const dirty = !sameSet(
    picked,
    user.roles.map((r) => r.id),
  );
  return (
    <Card withBorder>
      <Stack gap="xs">
        <Title order={2} size="h4">
          {t('users.rolesTitle')}
        </Title>
        {!canAssign ? (
          <Text>{user.roles.map((r) => r.name).join('، ') || t('users.noRoles')}</Text>
        ) : roles.isPending ? (
          <Skeleton height={48} />
        ) : roles.isError ? (
          <Alert color="red">
            {t(errorKey(roles.error, { FORBIDDEN: 'users.rolesNeedRead' }))}
          </Alert>
        ) : (
          <>
            <MultiSelect
              label={t('users.roles')}
              description={t('users.rolesHint')}
              data={(roles.data ?? []).map((r) => ({ value: r.id, label: r.name }))}
              value={picked}
              onChange={setPicked}
              searchable
              clearable
            />
            {error && (
              <Text c="red.7" role="alert">
                {t(error)}
              </Text>
            )}
            <Group justify="flex-end">
              <Button onClick={() => void submit()} loading={save.isPending} disabled={!dirty}>
                {t('users.saveRoles')}
              </Button>
            </Group>
          </>
        )}
      </Stack>
    </Card>
  );
};

// النطاق: قائمة فارغة تعني كل المستودعات، لذا نؤكد قبل توسيع نطاق مقيَّد إلى «الكل».
// Scope: an empty list means all warehouses, so we confirm before widening a restricted scope to "all".
export const UserScopeCard = ({ user }: { user: User }) => {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const canAssign = usePermission('identity.user.assign_warehouse');
  const scope = useQuery({
    queryKey: ['user-scope', user.id],
    queryFn: async () => (await api.get<string[]>(`/users/${user.id}/warehouses`)).data,
    enabled: canAssign,
  });
  const warehouses = useWarehouseOptions();
  const [picked, setPicked] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  useEffect(() => {
    if (scope.data) setPicked(scope.data);
  }, [scope.data]);
  const save = useMutation({
    mutationFn: (warehouseIds: string[]) =>
      api.put(`/users/${user.id}/warehouses`, { warehouseIds }),
  });

  if (!canAssign) return null;
  const current = scope.data ?? [];
  const dirty = !sameSet(picked, current);

  const submit = async (): Promise<void> => {
    setError(null);
    if (!setUserWarehousesSchema.safeParse({ warehouseIds: picked }).success) {
      setError('users.invalid');
      return;
    }
    try {
      await save.mutateAsync(picked);
      await qc.invalidateQueries({ queryKey: ['user-scope', user.id] });
      setConfirm(false);
    } catch (e) {
      setConfirm(false);
      setError(errorKey(e, ACCESS_ERRORS));
    }
  };

  return (
    <Card withBorder>
      <Stack gap="xs">
        <Title order={2} size="h4">
          {t('users.scopeTitle')}
        </Title>
        {scope.isPending || warehouses.isPending ? (
          <Skeleton height={48} />
        ) : scope.isError ? (
          <Alert color="red">{t(errorKey(scope.error, ACCESS_ERRORS))}</Alert>
        ) : (
          <>
            <Alert color={picked.length === 0 ? 'blue' : 'teal'}>
              {picked.length === 0
                ? t('users.scopeAll')
                : t('users.scopeLimited', { count: picked.length })}
            </Alert>
            <MultiSelect
              label={t('users.scopeWarehouses')}
              description={t('users.scopeHint')}
              data={(warehouses.data ?? []).map((w) => ({
                value: w.id,
                label: `${w.code} — ${w.name}`,
              }))}
              value={picked}
              onChange={setPicked}
              searchable
              clearable
            />
            {error && (
              <Text c="red.7" role="alert">
                {t(error)}
              </Text>
            )}
            <Group justify="flex-end">
              <Button
                onClick={() =>
                  picked.length === 0 && current.length > 0 ? setConfirm(true) : void submit()
                }
                loading={save.isPending}
                disabled={!dirty}
              >
                {t('users.saveScope')}
              </Button>
            </Group>
          </>
        )}
      </Stack>
      <ConfirmDialog
        opened={confirm}
        title={t('users.scopeWidenTitle')}
        message={t('users.scopeWidenImpact', { name: user.username })}
        confirmLabel={t('users.scopeWidenConfirm')}
        loading={save.isPending}
        onConfirm={() => void submit()}
        onClose={() => setConfirm(false)}
      />
    </Card>
  );
};
