import { createRoleSchema } from '@inventory/shared';
import {
  Alert,
  Badge,
  Button,
  Group,
  Modal,
  Skeleton,
  Stack,
  Table,
  Text,
  Textarea,
  TextInput,
  Title,
} from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import { errorKey } from '../../api/errors';
import { usePermission } from '../../auth/AuthProvider';
import { ROLE_ERRORS } from './types';
import type { Role } from './types';

export const rolesQuery = {
  queryKey: ['roles'],
  queryFn: async (): Promise<Role[]> => (await api.get<Role[]>('/roles')).data,
};

export const RolesPage = () => {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const canCreate = usePermission('identity.role.create');
  const [creating, { open, close }] = useDisclosure();
  const [form, setForm] = useState({ name: '', description: '' });
  const [error, setError] = useState<string | null>(null);
  const list = useQuery(rolesQuery);
  const create = useMutation({
    mutationFn: (body: { name: string; description?: string; permissions: [] }) =>
      api.post<Role>('/roles', body),
  });

  const submit = async (): Promise<void> => {
    setError(null);
    const description = form.description.trim();
    const body = {
      name: form.name.trim(),
      ...(description ? { description } : {}),
      permissions: [] as [],
    };
    if (!createRoleSchema.safeParse(body).success) {
      setError('roles.invalid');
      return;
    }
    try {
      const r = await create.mutateAsync(body);
      await qc.invalidateQueries({ queryKey: ['roles'] });
      close();
      setForm({ name: '', description: '' });
      await navigate({ to: '/roles/$id', params: { id: r.data.id } });
    } catch (e) {
      setError(errorKey(e, ROLE_ERRORS));
    }
  };

  return (
    <Stack>
      <Group justify="space-between">
        <Title order={1} size="h2">
          {t('roles.title')}
        </Title>
        {canCreate && (
          <Button
            onClick={() => {
              setError(null);
              open();
            }}
          >
            {t('roles.add')}
          </Button>
        )}
      </Group>
      {list.isPending ? (
        <Skeleton height={120} />
      ) : list.isError ? (
        <Alert color="red" role="alert">
          {t(errorKey(list.error, ROLE_ERRORS))}
        </Alert>
      ) : list.data.length === 0 ? (
        <Text>{t('roles.empty')}</Text>
      ) : (
        <Table.ScrollContainer minWidth={520}>
          <Table highlightOnHover>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>{t('roles.name')}</Table.Th>
                <Table.Th>{t('roles.description')}</Table.Th>
                <Table.Th>{t('roles.permissions')}</Table.Th>
                <Table.Th>{t('roles.users')}</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {list.data.map((r) => (
                <Table.Tr key={r.id}>
                  <Table.Td>
                    <Group gap="xs">
                      <Link to="/roles/$id" params={{ id: r.id }}>
                        {r.name}
                      </Link>
                      {r.isSystem && (
                        <Badge variant="light" color="gray">
                          {t('roles.system')}
                        </Badge>
                      )}
                    </Group>
                  </Table.Td>
                  <Table.Td>{r.description ?? '—'}</Table.Td>
                  <Table.Td>{r.permissions.length}</Table.Td>
                  <Table.Td>{r.userCount}</Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      )}
      <Modal
        opened={creating}
        onClose={close}
        title={t('roles.add')}
        closeButtonProps={{ 'aria-label': t('common.closeDialog') }}
      >
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <Stack>
            <Text size="sm" c="dimmed">
              {t('roles.createHint')}
            </Text>
            <TextInput
              label={t('roles.name')}
              required
              data-autofocus
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.currentTarget.value })}
            />
            <Textarea
              label={t('roles.description')}
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.currentTarget.value })}
            />
            {error && (
              <Alert color="red" role="alert">
                {t(error)}
              </Alert>
            )}
            <Group justify="flex-end">
              <Button variant="default" onClick={close}>
                {t('common.cancel')}
              </Button>
              <Button type="submit" loading={create.isPending}>
                {t('roles.create')}
              </Button>
            </Group>
          </Stack>
        </form>
      </Modal>
    </Stack>
  );
};
