import { PERMISSIONS, updateRoleSchema } from '@inventory/shared';
import type { Permission } from '@inventory/shared';
import {
  Alert,
  Anchor,
  Badge,
  Button,
  Card,
  Checkbox,
  Group,
  Skeleton,
  Stack,
  Text,
  Textarea,
  TextInput,
  Title,
} from '@mantine/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import { errorKey } from '../../api/errors';
import { useCan, usePermission } from '../../auth/AuthProvider';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { diffSets, groupPermissions, missingRead, sameSet } from './groups';
import { rolesQuery } from './RolesPage';
import { ROLE_ERRORS } from './types';
import type { Role } from './types';

const MODULES = groupPermissions();

// محرّر الدور: الصلاحيات مجمّعة (الوحدة ← المورد ← الأفعال). ما لا تملكه أنت يُعطَّل لأن الخادم يمنع منحه.
// Role editor: permissions grouped (module → resource → actions). What you do not hold is disabled, since the server forbids granting it.
export const RoleDetailPage = ({ id }: { id: string }) => {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const can = useCan();
  const canUpdate = usePermission('identity.role.update');
  const canDelete = usePermission('identity.role.delete');
  const list = useQuery(rolesQuery);
  const role = list.data?.find((r) => r.id === id);

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [confirm, setConfirm] = useState<'save' | 'delete' | null>(null);
  useEffect(() => {
    if (!role) return;
    setName(role.name);
    setDescription(role.description ?? '');
    setPicked(new Set(role.permissions));
  }, [role]);

  const save = useMutation({
    mutationFn: (body: object) => api.patch<Role>(`/roles/${id}`, body),
  });
  const remove = useMutation({ mutationFn: () => api.del(`/roles/${id}`) });

  if (list.isPending) return <Skeleton height={160} />;
  if (list.isError || !role)
    return (
      <Stack>
        <Alert color="red" role="alert">
          {t(role ? errorKey(list.error, ROLE_ERRORS) : 'roles.notFound')}
        </Alert>
        <Anchor component={Link} to="/roles">
          {t('roles.back')}
        </Anchor>
      </Stack>
    );

  const editable = canUpdate && !role.isSystem;
  const before = new Set<string>(role.permissions);
  const dirty =
    name.trim() !== role.name ||
    description.trim() !== (role.description ?? '') ||
    !sameSet(before, picked);
  const diff = diffSets(before, picked);
  const warnings = missingRead(picked);

  const toggle = (perms: readonly Permission[], on: boolean): void =>
    setPicked((prev) => {
      const next = new Set(prev);
      // نغيّر فقط ما يحقّ له منحه. Only touch what the user may grant.
      for (const p of perms) {
        if (!on) next.delete(p);
        else if (can(p)) next.add(p);
      }
      return next;
    });

  const submit = async (): Promise<void> => {
    setError(null);
    setSaved(false);
    const body = {
      version: role.version,
      name: name.trim(),
      description: description.trim() || null,
      permissions: PERMISSIONS.filter((p) => picked.has(p)),
    };
    if (!updateRoleSchema.safeParse(body).success) {
      setError('roles.invalid');
      setConfirm(null);
      return;
    }
    try {
      await save.mutateAsync(body);
      await qc.invalidateQueries({ queryKey: ['roles'] });
      await qc.invalidateQueries({ queryKey: ['users'] });
      setSaved(true);
    } catch (e) {
      setError(errorKey(e, ROLE_ERRORS));
    }
    setConfirm(null);
  };
  const doDelete = async (): Promise<void> => {
    setError(null);
    try {
      await remove.mutateAsync();
      await qc.invalidateQueries({ queryKey: ['roles'] });
      setConfirm(null);
      await navigate({ to: '/roles' });
    } catch (e) {
      setError(errorKey(e, ROLE_ERRORS));
      setConfirm(null);
    }
  };
  // دور مسنَد لمستخدمين يحتاج تأكيداً بالأثر قبل تغيير صلاحياته. A role held by users needs an impact confirmation first.
  const onSave = (): void => {
    if (role.userCount > 0 && (diff.added.length > 0 || diff.removed.length > 0))
      setConfirm('save');
    else void submit();
  };

  return (
    <Stack>
      <Anchor component={Link} to="/roles">
        {t('roles.back')}
      </Anchor>
      <Group justify="space-between">
        <Group>
          <Title order={1} size="h2">
            {role.name}
          </Title>
          {role.isSystem && (
            <Badge variant="light" color="gray">
              {t('roles.system')}
            </Badge>
          )}
        </Group>
        <Text c="dimmed">{t('roles.count', { n: picked.size, total: PERMISSIONS.length })}</Text>
      </Group>
      {role.isSystem && <Alert color="gray">{t('roles.systemNote')}</Alert>}
      {!role.isSystem && !canUpdate && <Alert color="gray">{t('roles.readOnlyNote')}</Alert>}
      {saved && <Alert color="green">{t('roles.saved')}</Alert>}
      {error && (
        <Alert color="red" role="alert">
          {t(error)}
        </Alert>
      )}

      <Card withBorder>
        <Stack>
          <TextInput
            label={t('roles.name')}
            value={name}
            readOnly={!editable}
            onChange={(e) => setName(e.currentTarget.value)}
          />
          <Textarea
            label={t('roles.description')}
            value={description}
            readOnly={!editable}
            onChange={(e) => setDescription(e.currentTarget.value)}
          />
        </Stack>
      </Card>

      {MODULES.map((m) => {
        const all = m.resources.flatMap((r) => r.actions.map((a) => a.permission));
        return (
          <Card withBorder key={m.module}>
            <Stack>
              <Group justify="space-between">
                <Title order={2} size="h4">
                  {t(`perm.module.${m.module}`)}
                </Title>
                {editable && (
                  <Group gap="xs">
                    <Button
                      size="xs"
                      variant="light"
                      aria-label={`${t('roles.selectAll')} — ${t(`perm.module.${m.module}`)}`}
                      onClick={() => toggle(all, true)}
                    >
                      {t('roles.selectAll')}
                    </Button>
                    <Button
                      size="xs"
                      variant="default"
                      aria-label={`${t('roles.clearAll')} — ${t(`perm.module.${m.module}`)}`}
                      onClick={() => toggle(all, false)}
                    >
                      {t('roles.clearAll')}
                    </Button>
                  </Group>
                )}
              </Group>
              {m.resources.map((r) => {
                const labelId = `res-${m.module}-${r.resource}`;
                return (
                  <div key={r.resource} role="group" aria-labelledby={labelId}>
                    <Text fw={600} id={labelId}>
                      {t(`perm.resource.${r.resource}`)}
                    </Text>
                    <Stack gap={4} mt={4}>
                      {r.actions.map((a) => {
                        const held = can(a.permission);
                        return (
                          <Checkbox
                            key={a.permission}
                            label={t(`perm.action.${a.action}`)}
                            description={
                              !held && editable
                                ? `${t(`perm.desc.${m.module}.${r.resource}.${a.action}`)} — ${t('roles.notHeld')}`
                                : t(`perm.desc.${m.module}.${r.resource}.${a.action}`)
                            }
                            checked={picked.has(a.permission)}
                            disabled={!editable || (!held && !picked.has(a.permission))}
                            onChange={(e) => toggle([a.permission], e.currentTarget.checked)}
                          />
                        );
                      })}
                    </Stack>
                  </div>
                );
              })}
            </Stack>
          </Card>
        );
      })}

      {warnings.map((w) => (
        <Alert color="orange" key={w}>
          {t('roles.missingRead', {
            resource: t(`perm.resource.${w.split('.')[1] ?? ''}`),
          })}
        </Alert>
      ))}

      {editable && (
        <Group justify="space-between">
          {canDelete ? (
            <Stack gap={4}>
              <Button
                color="red"
                variant="light"
                disabled={role.userCount > 0}
                onClick={() => setConfirm('delete')}
              >
                {t('roles.delete')}
              </Button>
              {role.userCount > 0 && (
                <Text size="sm" c="dimmed">
                  {t('roles.deleteBlocked', { n: role.userCount })}
                </Text>
              )}
            </Stack>
          ) : (
            <span />
          )}
          <Button onClick={onSave} loading={save.isPending} disabled={!dirty}>
            {t('roles.save')}
          </Button>
        </Group>
      )}

      <ConfirmDialog
        opened={confirm === 'save'}
        title={t('roles.saveTitle')}
        message={t('roles.saveImpact', {
          n: role.userCount,
          added: diff.added.length,
          removed: diff.removed.length,
        })}
        confirmLabel={t('roles.confirmSave')}
        loading={save.isPending}
        onConfirm={() => void submit()}
        onClose={() => setConfirm(null)}
      />
      <ConfirmDialog
        opened={confirm === 'delete'}
        title={t('roles.deleteTitle')}
        message={t('roles.deleteMessage', { name: role.name })}
        confirmLabel={t('roles.delete')}
        loading={remove.isPending}
        onConfirm={() => void doDelete()}
        onClose={() => setConfirm(null)}
      />
    </Stack>
  );
};
