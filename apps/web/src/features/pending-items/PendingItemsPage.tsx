import {
  Alert,
  Badge,
  Group,
  Pagination,
  Select,
  Skeleton,
  Stack,
  Table,
  Text,
  Title,
  UnstyledButton,
} from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import { errorKey } from '../../api/errors';
import type { PageMeta } from '../warehouses/types';
import { PendingReviewModal } from './PendingReviewModal';
import type { PendingItem, PendingSearch } from './types';

const PAGE_SIZE = 25;
const STATUS_COLOR = { pending: 'gray', approved: 'green', rejected: 'red' } as const;

export const PendingItemsPage = ({
  search,
  onSearch,
}: {
  search: PendingSearch;
  onSearch: (next: Partial<PendingSearch>) => void;
}) => {
  const { t } = useTranslation();
  const [open, setOpen] = useState<PendingItem | null>(null);

  const list = useQuery({
    queryKey: ['pending-items', search],
    queryFn: async () => {
      const p = new URLSearchParams({ page: String(search.page), pageSize: String(PAGE_SIZE) });
      if (search.status !== 'all') p.set('status', search.status);
      const r = await api.get<PendingItem[]>(`/pending-items?${p.toString()}`);
      return { rows: r.data, meta: r.meta as unknown as PageMeta };
    },
  });

  return (
    <Stack>
      <Title order={1} size="h2">
        {t('pending.title')}
      </Title>
      <Select
        label={t('entity.status')}
        w={240}
        allowDeselect={false}
        data={[
          { value: 'pending', label: t('pending.status.pending') },
          { value: 'approved', label: t('pending.status.approved') },
          { value: 'rejected', label: t('pending.status.rejected') },
          { value: 'all', label: t('entity.all') },
        ]}
        value={search.status}
        onChange={(v) => onSearch({ status: (v ?? 'pending') as PendingSearch['status'], page: 1 })}
      />
      {list.isError && <Alert color="red">{t(errorKey(list.error))}</Alert>}
      {list.isPending ? (
        <Skeleton height={160} />
      ) : (
        list.data && (
          <>
            <Table.ScrollContainer minWidth={560}>
              <Table striped highlightOnHover>
                <Table.Thead>
                  <Table.Tr>
                    <Table.Th>{t('pending.barcode')}</Table.Th>
                    <Table.Th>{t('pending.name')}</Table.Th>
                    <Table.Th>{t('pending.price')}</Table.Th>
                    <Table.Th>{t('pending.context')}</Table.Th>
                    <Table.Th>{t('pending.by')}</Table.Th>
                    <Table.Th>{t('entity.status')}</Table.Th>
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {list.data.rows.map((r) => (
                    <Table.Tr key={r.id}>
                      <Table.Td dir="ltr">
                        <UnstyledButton c="teal.8" td="underline" onClick={() => setOpen(r)}>
                          {r.barcode}
                        </UnstyledButton>
                      </Table.Td>
                      <Table.Td>{r.name}</Table.Td>
                      <Table.Td dir="ltr">{r.price ?? '—'}</Table.Td>
                      <Table.Td>
                        {[
                          r.taskNo !== null ? `#${r.taskNo} ${r.taskTitle ?? ''}`.trim() : null,
                          r.locationCode
                            ? `${r.locationCode}${r.locationName ? ` · ${r.locationName}` : ''}`
                            : null,
                          r.quantity
                            ? `${t('pending.quantity')}: ${r.quantity}${r.unitName ? ` ${r.unitName}` : ''}`
                            : null,
                          r.supplier,
                          r.category,
                          r.accountNo,
                        ]
                          .filter(Boolean)
                          .join(' · ') || '—'}
                      </Table.Td>
                      <Table.Td>{r.createdByName}</Table.Td>
                      <Table.Td>
                        <Badge color={STATUS_COLOR[r.status]} variant="light">
                          {t(`pending.status.${r.status}`)}
                        </Badge>
                      </Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
            </Table.ScrollContainer>
            {list.data.rows.length === 0 && <Text c="dimmed">{t('pending.empty')}</Text>}
            {list.data.meta.totalPages > 1 && (
              <Group>
                <Pagination
                  total={list.data.meta.totalPages}
                  value={search.page}
                  onChange={(page) => onSearch({ page })}
                />
              </Group>
            )}
          </>
        )
      )}
      {open && <PendingReviewModal item={open} onClose={() => setOpen(null)} />}
    </Stack>
  );
};
