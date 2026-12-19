import {
  Alert,
  Badge,
  Button,
  Checkbox,
  Group,
  Pagination,
  Select,
  Skeleton,
  Stack,
  Table,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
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
import { BarcodeLabelsModal } from './BarcodeLabelsModal';
import { BulkDeleteModal } from './BulkDeleteModal';
import { ItemFormModal } from './ItemFormModal';
import type { Item, ItemSearch } from './types';

const PAGE_SIZE = 25;
const queryString = (s: ItemSearch): string => {
  const p = new URLSearchParams({
    page: String(s.page),
    pageSize: String(PAGE_SIZE),
    sort: s.sort,
    dir: s.dir,
  });
  for (const k of ['q', 'category', 'supplier', 'active', 'includeHidden'] as const)
    if (s[k]) p.set(k, s[k]);
  return p.toString();
};

// حقل بحث يرسل بعد توقف الكتابة. A search field that sends once typing pauses.
const DebouncedInput = ({
  label,
  value,
  onCommit,
}: {
  label: string;
  value: string;
  onCommit: (v: string) => void;
}) => {
  const [term, setTerm] = useState(value);
  useEffect(() => setTerm(value), [value]);
  useEffect(() => {
    if (term === value) return;
    const id = setTimeout(() => onCommit(term), 300);
    return () => clearTimeout(id);
  }, [term, value, onCommit]);
  return <TextInput label={label} value={term} onChange={(e) => setTerm(e.currentTarget.value)} />;
};

export const ItemsPage = ({
  search,
  onSearch,
}: {
  search: ItemSearch;
  onSearch: (next: Partial<ItemSearch>) => void;
}) => {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const canCreate = usePermission('inventory.item.create');
  const canImport = usePermission('inventory.item.import');
  const canDelete = usePermission('inventory.item.delete');
  const canUpdate = usePermission('inventory.item.update');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulk, setBulk] = useState<'selected' | 'all' | null>(null);
  const [bulkError, setBulkError] = useState<string | null>(null);
  const [creating, { open, close }] = useDisclosure();
  const [labels, labelsCtl] = useDisclosure();

  const list = useQuery({
    queryKey: ['items', search],
    queryFn: async () => {
      const r = await api.get<Item[]>(`/items?${queryString(search)}`);
      return { rows: r.data, meta: r.meta as unknown as PageMeta };
    },
  });
  const create = useMutation({
    mutationFn: (payload: Record<string, unknown>) => api.post('/items', payload),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['items'] }),
  });

  // الاختيار يخص الصفحة والبحث الحاليين فقط. Selection belongs to the current page and search only.
  const view = queryString(search);
  useEffect(() => setSelected(new Set()), [view]);
  const rows = list.data?.rows ?? [];
  const total = list.data?.meta.total ?? 0;
  const allOnPage = rows.length > 0 && rows.every((r) => selected.has(r.id));
  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const restore = useMutation({
    mutationFn: (i: Item) =>
      api.patch(`/items/${i.id}`, { version: i.version, importHidden: false }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['items'] }),
  });
  const bulkDelete = useMutation({
    mutationFn: () => {
      const { q, category, supplier, active } = search;
      const filter = Object.fromEntries(
        Object.entries({ q, category, supplier, active }).filter(([, v]) => v),
      );
      return api.post<{ deleted: number }>(
        '/items/bulk-delete',
        bulk === 'all' ? { filter, expectedCount: total } : { ids: [...selected] },
      );
    },
    onSuccess: () => {
      setBulk(null);
      setSelected(new Set());
      return qc.invalidateQueries({ queryKey: ['items'] });
    },
    onError: (e) => setBulkError(t(errorKey(e, { COUNT_CHANGED: 'items.bulkCountChanged' }))),
  });
  const sortBy = (col: ItemSearch['sort']) =>
    onSearch({
      sort: col,
      dir: search.sort === col && search.dir === 'asc' ? 'desc' : 'asc',
      page: 1,
    });
  const th = (col: ItemSearch['sort'], label: string) => (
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
          {t('items.title')}
        </Title>
        <Group>
          <Button variant="default" disabled={rows.length === 0} onClick={labelsCtl.open}>
            {t('labels.open')}
          </Button>
          {canImport && (
            <Button component={Link} to="/items/import" variant="default">
              {t('import.open')}
            </Button>
          )}
          {canDelete && selected.size > 0 && (
            <Button
              color="red"
              variant="light"
              onClick={() => {
                setBulkError(null);
                setBulk('selected');
              }}
            >
              {t('items.bulkDeleteSelected', { count: selected.size })}
            </Button>
          )}
          {canDelete && total > 0 && (
            <Button
              color="red"
              variant="default"
              onClick={() => {
                setBulkError(null);
                setBulk('all');
              }}
            >
              {t('items.bulkDeleteAll', { count: total })}
            </Button>
          )}
          {canCreate && <Button onClick={open}>{t('items.add')}</Button>}
        </Group>
      </Group>

      <Group align="flex-end">
        <DebouncedInput
          label={t('common.search')}
          value={search.q}
          onCommit={(q) => onSearch({ q, page: 1 })}
        />
        <DebouncedInput
          label={t('items.category')}
          value={search.category}
          onCommit={(category) => onSearch({ category, page: 1 })}
        />
        <DebouncedInput
          label={t('items.supplier')}
          value={search.supplier}
          onCommit={(supplier) => onSearch({ supplier, page: 1 })}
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
          onChange={(v) => onSearch({ active: (v ?? '') as ItemSearch['active'], page: 1 })}
        />
        <Checkbox
          label={t('items.includeHidden')}
          checked={search.includeHidden === 'true'}
          onChange={(e) =>
            onSearch({ includeHidden: e.currentTarget.checked ? 'true' : '', page: 1 })
          }
        />
      </Group>

      {list.isError && <Alert color="red">{t(errorKey(list.error))}</Alert>}
      {list.isPending ? (
        <Skeleton height={160} />
      ) : (
        list.data && (
          <>
            <Table.ScrollContainer minWidth={640}>
              <Table striped highlightOnHover>
                <Table.Thead>
                  <Table.Tr>
                    {canDelete && (
                      <Table.Th w={40}>
                        <Checkbox
                          aria-label={t('items.bulkSelectAll')}
                          checked={allOnPage}
                          indeterminate={!allOnPage && selected.size > 0}
                          onChange={() =>
                            setSelected(allOnPage ? new Set() : new Set(rows.map((r) => r.id)))
                          }
                        />
                      </Table.Th>
                    )}
                    {th('barcode', t('items.barcode'))}
                    {th('name', t('items.name'))}
                    <Table.Th>{t('items.category')}</Table.Th>
                    {th('price', t('items.price'))}
                    <Table.Th>{t('items.baseUnit')}</Table.Th>
                    <Table.Th>{t('entity.status')}</Table.Th>
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {list.data.rows.map((i) => (
                    <Table.Tr key={i.id}>
                      {canDelete && (
                        <Table.Td>
                          <Checkbox
                            aria-label={t('items.bulkSelectRow', { barcode: i.barcode })}
                            checked={selected.has(i.id)}
                            onChange={() => toggle(i.id)}
                          />
                        </Table.Td>
                      )}
                      <Table.Td>
                        <Link to="/items/$id" params={{ id: i.id }}>
                          {i.barcode}
                        </Link>
                      </Table.Td>
                      <Table.Td>{i.name}</Table.Td>
                      <Table.Td>{i.category ?? '—'}</Table.Td>
                      <Table.Td>{i.price ?? '—'}</Table.Td>
                      <Table.Td>{i.baseUnit}</Table.Td>
                      <Table.Td>
                        <Group gap={4} wrap="nowrap">
                          <Badge color={i.active ? 'teal' : 'gray'} variant="light">
                            {i.active ? t('entity.activeBadge') : t('entity.inactiveBadge')}
                          </Badge>
                          {i.importHidden && (
                            <>
                              <Badge color="orange" variant="light">
                                {t('items.importHiddenBadge')}
                              </Badge>
                              {canUpdate && (
                                <Button
                                  size="xs"
                                  variant="light"
                                  loading={restore.isPending}
                                  onClick={() => restore.mutate(i)}
                                >
                                  {t('items.restoreHidden')}
                                </Button>
                              )}
                            </>
                          )}
                        </Group>
                      </Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
            </Table.ScrollContainer>
            {list.data.rows.length === 0 && <Text c="dimmed">{t('items.empty')}</Text>}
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

      {/* الملصقات للمحدد إن وجد وإلا لصفحة العرض الحالية. Labels for the selection when there is one, else the current page. */}
      <BarcodeLabelsModal
        opened={labels}
        items={selected.size > 0 ? rows.filter((r) => selected.has(r.id)) : rows}
        selected={selected.size > 0}
        onClose={labelsCtl.close}
      />
      <BulkDeleteModal
        opened={bulk !== null}
        all={bulk === 'all'}
        count={bulk === 'all' ? total : selected.size}
        loading={bulkDelete.isPending}
        error={bulkError}
        onConfirm={() => bulkDelete.mutate()}
        onClose={() => setBulk(null)}
      />
      <ItemFormModal
        opened={creating}
        mode="create"
        onSubmit={async (payload) => {
          await create.mutateAsync(payload);
          close();
        }}
        onClose={close}
      />
    </Stack>
  );
};
