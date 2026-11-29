import {
  Alert,
  Badge,
  Button,
  Group,
  Modal,
  Pagination,
  Select,
  Skeleton,
  Stack,
  Table,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { createUserSchema } from '@inventory/shared';
import { useDisclosure } from '@mantine/hooks';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import { errorKey } from '../../api/errors';
import { usePermission } from '../../auth/AuthProvider';
import { SortableTh } from '../../components/SortableTh';
import type { PageMeta } from '../warehouses/types';
import { TemporaryPasswordModal } from './TemporaryPasswordModal';
import { USER_ERRORS } from './types';
import type { User, UserSearch, UserSecret } from './types';

const PAGE_SIZE = 25;
const queryString = (s: UserSearch): string => {
  const p = new URLSearchParams({
    page: String(s.page),
    pageSize: String(PAGE_SIZE),
    sort: s.sort,
    dir: s.dir,
  });
  if (s.q) p.set('q', s.q);
  if (s.active) p.set('active', s.active);
  return p.toString();
};

export const UsersPage = ({
  search,
  onSearch,
}: {
  search: UserSearch;
  onSearch: (next: Partial<UserSearch>) => void;
}) => {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const canCreate = usePermission('identity.user.create');
  const [creating, { open, close }] = useDisclosure();
  const [form, setForm] = useState({ username: '', displayName: '' });
  const [error, setError] = useState<string | null>(null);
  const [secret, setSecret] = useState<{ username: string; password: string } | null>(null);

  const [term, setTerm] = useState(search.q);
  useEffect(() => setTerm(search.q), [search.q]);
  useEffect(() => {
    if (term === search.q) return;
    const id = setTimeout(() => onSearch({ q: term, page: 1 }), 300);
    return () => clearTimeout(id);
  }, [term, search.q, onSearch]);

  const list = useQuery({
    queryKey: ['users', search],
    queryFn: async () => {
      const r = await api.get<User[]>(`/users?${queryString(search)}`);
      return { rows: r.data, meta: r.meta as unknown as PageMeta };
    },
  });

  const create = useMutation({
    mutationFn: (v: { username: string; displayName: string }) => api.post<UserSecret>('/users', v),
  });
  const submit = async (): Promise<void> => {
    setError(null);
    const payload = { username: form.username.trim(), displayName: form.displayName.trim() };
    if (!createUserSchema.safeParse(payload).success) {
      setError('users.invalid');
      return;
    }
    try {
      const r = await create.mutateAsync(payload);
      await qc.invalidateQueries({ queryKey: ['users'] });
      close();
      setForm({ username: '', displayName: '' });
      setSecret({ username: r.data.user.username, password: r.data.temporaryPassword });
    } catch (e) {
      setError(errorKey(e, USER_ERRORS));
    }
  };

  const sortBy = (col: UserSearch['sort']) =>
    onSearch({
      sort: col,
      dir: search.sort === col && search.dir === 'asc' ? 'desc' : 'asc',
      page: 1,
    });
  const header = (col: UserSearch['sort'], label: string) => (
    <SortableTh
      label={label}
      active={search.sort === col}
      dir={search.dir}
      onSort={() => sortBy(col)}
    />
  );

  return (
    <Stack>
      <Group justify="space-between">
        <Title order={1} size="h2">
          {t('users.title')}
        </Title>
        {canCreate && (
          <Button
            onClick={() => {
              setError(null);
              open();
            }}
          >
            {t('users.add')}
          </Button>
        )}
      </Group>

      <Group align="flex-end">
        <TextInput
          label={t('common.search')}
          value={term}
          onChange={(e) => setTerm(e.currentTarget.value)}
        />
        <Select
          label={t('entity.status')}
          allowDeselect={false}
          data={[
            { value: '', label: t('entity.all') },
            { value: 'true', label: t('entity.activeOnly') },
            { value: 'false', label: t('entity.inactiveOnly') },
          ]}
          value={search.active}
          onChange={(v) => onSearch({ active: (v ?? '') as UserSearch['active'], page: 1 })}
        />
      </Group>

      {list.isError && <Alert color="red">{t(errorKey(list.error))}</Alert>}
      {list.isPending ? (
        <Skeleton height={160} />
      ) : (
        list.data && (
          <>
            <Table.ScrollContainer minWidth={520}>
              <Table striped highlightOnHover>
                <Table.Thead>
                  <Table.Tr>
                    {header('username', t('users.username'))}
                    {header('displayName', t('users.displayName'))}
                    <Table.Th>{t('users.roles')}</Table.Th>
                    <Table.Th>{t('entity.status')}</Table.Th>
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {list.data.rows.map((u) => (
                    <Table.Tr key={u.id}>
                      <Table.Td>
                        <Link to="/users/$id" params={{ id: u.id }}>
                          {u.username}
                        </Link>
                      </Table.Td>
                      <Table.Td>{u.displayName}</Table.Td>
                      <Table.Td>{u.roles.map((r) => r.name).join('، ') || '—'}</Table.Td>
                      <Table.Td>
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
                      </Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
            </Table.ScrollContainer>
            {list.data.rows.length === 0 && <Text c="dimmed">{t('users.empty')}</Text>}
            {list.data.meta.totalPages > 1 && (
              <Pagination
                total={list.data.meta.totalPages}
                value={search.page}
                onChange={(page) => onSearch({ page })}
              />
            )}
          </>
        )
      )}

      <Modal
        closeButtonProps={{ 'aria-label': t('common.closeDialog') }}
        opened={creating}
        onClose={close}
        title={t('users.add')}
        centered
      >
        <Stack>
          <TextInput
            label={t('users.username')}
            description={t('users.usernameHint')}
            value={form.username}
            onChange={(e) => setForm({ ...form, username: e.currentTarget.value })}
            data-autofocus
          />
          <TextInput
            label={t('users.displayName')}
            value={form.displayName}
            onChange={(e) => setForm({ ...form, displayName: e.currentTarget.value })}
          />
          <Text c="dimmed" size="sm">
            {t('users.createHint')}
          </Text>
          {error && (
            <Text c="red.7" role="alert">
              {t(error)}
            </Text>
          )}
          <Group justify="flex-end">
            <Button variant="default" onClick={close}>
              {t('common.cancel')}
            </Button>
            <Button onClick={() => void submit()} loading={create.isPending}>
              {t('users.create')}
            </Button>
          </Group>
        </Stack>
      </Modal>
      <TemporaryPasswordModal
        username={secret?.username ?? ''}
        password={secret?.password ?? null}
        onClose={() => setSecret(null)}
      />
    </Stack>
  );
};
