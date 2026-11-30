import {
  Alert,
  Badge,
  Button,
  Card,
  Group,
  Modal,
  Skeleton,
  Stack,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { updateUserSchema } from '@inventory/shared';
import { useDisclosure } from '@mantine/hooks';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, ApiError } from '../../api/client';
import { errorKey } from '../../api/errors';
import { useAuth, usePermission } from '../../auth/AuthProvider';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { formatDateTime } from '../../format';
import { UserRolesCard, UserScopeCard } from './UserAccessCards';
import { TemporaryPasswordModal } from './TemporaryPasswordModal';
import { parseUserSearch, USER_ERRORS } from './types';
import type { User, UserSecret } from './types';

export const UserDetailPage = ({ id }: { id: string }) => {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const { state } = useAuth();
  const canUpdate = usePermission('identity.user.update');
  const canReset = usePermission('identity.user.reset_password');
  const isSelf = state.status === 'authed' && state.user.id === id;

  const q = useQuery({
    queryKey: ['user', id],
    queryFn: async () => (await api.get<User>(`/users/${id}`)).data,
    retry: false,
  });
  const [editing, editCtl] = useDisclosure();
  const [deact, deactCtl] = useDisclosure();
  const [reset, resetCtl] = useDisclosure();
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);

  const refresh = async (): Promise<void> => {
    await qc.invalidateQueries({ queryKey: ['user', id] });
    await qc.invalidateQueries({ queryKey: ['users'] });
  };
  const patch = useMutation({
    mutationFn: (body: Record<string, unknown>) => api.patch<User>(`/users/${id}`, body),
  });
  const resetPw = useMutation({
    mutationFn: () => api.post<UserSecret>(`/users/${id}/reset-password`),
  });

  // كل تعديل يمرّ على المخطط المشترك ويحمل النسخة (قفل متفائل). Every change is validated by the shared schema and carries the version (optimistic lock).
  const send = async (
    u: User,
    change: { displayName?: string; active?: boolean },
  ): Promise<boolean> => {
    setError(null);
    const body = { version: u.version, ...change };
    if (!updateUserSchema.safeParse(body).success) {
      setError('users.invalid');
      return false;
    }
    try {
      await patch.mutateAsync(body);
      await refresh();
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.code === 'VERSION_CONFLICT') await refresh();
      setError(errorKey(e, USER_ERRORS));
      return false;
    }
  };

  if (q.isError)
    return (
      <Alert color="red">
        {t(
          q.error instanceof ApiError && q.error.status === 404
            ? 'users.notFound'
            : errorKey(q.error),
        )}
      </Alert>
    );
  if (!q.data) return <Skeleton height={160} />;
  const u = q.data;

  return (
    <Stack>
      <Link to="/users" search={parseUserSearch({})}>
        {t('users.back')}
      </Link>
      <Group justify="space-between">
        <Title order={1} size="h2">
          {u.username}
        </Title>
        <Group gap={4}>
          <Badge color={u.active ? 'teal' : 'gray'} variant="light">
            {u.active ? t('entity.activeBadge') : t('entity.inactiveBadge')}
          </Badge>
          {u.mustChangePassword && (
            <Badge color="orange" variant="outline">
              {t('users.mustChange')}
            </Badge>
          )}
        </Group>
      </Group>

      {error && <Alert color="red">{t(error)}</Alert>}

      <Card withBorder>
        <Stack gap="xs">
          <Text>
            <b>{t('users.displayName')}:</b> {u.displayName}
          </Text>
          <Text>
            <b>{t('users.lastLogin')}:</b>{' '}
            {u.lastLoginAt ? formatDateTime(u.lastLoginAt, i18n.language) : t('users.never')}
          </Text>
          {u.lockedUntil && new Date(u.lockedUntil) > new Date() && (
            <Text c="orange.8">
              {t('users.locked', { until: formatDateTime(u.lockedUntil, i18n.language) })}
            </Text>
          )}
        </Stack>
      </Card>

      <UserRolesCard user={u} />
      <UserScopeCard user={u} />

      <Group>
        {canUpdate && (
          <Button
            variant="default"
            onClick={() => {
              setName(u.displayName);
              setError(null);
              editCtl.open();
            }}
          >
            {t('users.editName')}
          </Button>
        )}
        {canUpdate &&
          (u.active ? (
            <Button
              color="red"
              variant="light"
              disabled={isSelf}
              onClick={() => {
                setError(null);
                deactCtl.open();
              }}
            >
              {t('users.deactivate')}
            </Button>
          ) : (
            <Button variant="light" onClick={() => void send(u, { active: true })}>
              {t('users.activate')}
            </Button>
          ))}
        {canReset && (
          <Button
            variant="default"
            disabled={isSelf}
            onClick={() => {
              setError(null);
              resetCtl.open();
            }}
          >
            {t('users.resetPassword')}
          </Button>
        )}
      </Group>
      {isSelf && (canUpdate || canReset) && <Text c="dimmed">{t('users.selfHint')}</Text>}

      <Modal
        closeButtonProps={{ 'aria-label': t('common.closeDialog') }}
        opened={editing}
        onClose={editCtl.close}
        title={t('users.editName')}
        centered
      >
        <Stack>
          <TextInput
            label={t('users.displayName')}
            value={name}
            onChange={(e) => setName(e.currentTarget.value)}
            data-autofocus
          />
          <Group justify="flex-end">
            <Button variant="default" onClick={editCtl.close}>
              {t('common.cancel')}
            </Button>
            <Button
              loading={patch.isPending}
              onClick={() =>
                void send(u, { displayName: name.trim() }).then((ok) => ok && editCtl.close())
              }
            >
              {t('common.save')}
            </Button>
          </Group>
        </Stack>
      </Modal>

      <ConfirmDialog
        opened={deact}
        title={t('users.deactivate')}
        message={t('users.deactivateImpact', { name: u.username })}
        confirmLabel={t('users.deactivate')}
        loading={patch.isPending}
        error={error ? t(error) : null}
        onConfirm={() => void send(u, { active: false }).then((ok) => ok && deactCtl.close())}
        onClose={deactCtl.close}
      />
      <ConfirmDialog
        opened={reset}
        title={t('users.resetPassword')}
        message={t('users.resetImpact', { name: u.username })}
        confirmLabel={t('users.resetPassword')}
        loading={resetPw.isPending}
        error={error ? t(error) : null}
        onConfirm={() => {
          setError(null);
          resetPw.mutate(undefined, {
            onSuccess: async (r) => {
              resetCtl.close();
              setSecret(r.data.temporaryPassword);
              await refresh();
            },
            onError: (e) => setError(errorKey(e, USER_ERRORS)),
          });
        }}
        onClose={resetCtl.close}
      />
      <TemporaryPasswordModal
        username={u.username}
        password={secret}
        onClose={() => setSecret(null)}
      />
    </Stack>
  );
};
