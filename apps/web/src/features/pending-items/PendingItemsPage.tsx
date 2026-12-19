import {
  Alert,
  Badge,
  Button,
  Card,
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
import { useMediaQuery } from '@mantine/hooks';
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
  const isPhone = useMediaQuery('(max-width: 62em)');

  const list = useQuery({
    queryKey: ['pending-items', search],
    queryFn: async () => {
      const p = new URLSearchParams({ page: String(search.page), pageSize: String(PAGE_SIZE) });
      if (search.status !== 'all') p.set('status', search.status);
      const r = await api.get<PendingItem[]>(`/pending-items?${p.toString()}`);
      return { rows: r.data, meta: r.meta as unknown as PageMeta };
    },
  });

  const contextOf = (r: PendingItem) =>
    [
      r.taskNo !== null ? `#${r.taskNo} ${r.taskTitle ?? ''}`.trim() : null,
      r.locationCode ? `${r.locationCode}${r.locationName ? ` · ${r.locationName}` : ''}` : null,
      r.quantity
        ? `${t('pending.quantity')}: ${r.quantity}${r.unitName ? ` ${r.unitName}` : ''}`
        : null,
      r.supplier,
      r.category,
      r.accountNo,
    ].filter(Boolean) as string[];

  const statusBadge = (r: PendingItem) => (
    <Badge color={STATUS_COLOR[r.status]} variant="light" size="lg">
      {t(`pending.status.${r.status}`)}
    </Badge>
  );

  return (
    <Stack>
      <Title order={1} size="h2">
        {t('pending.title')}
      </Title>
      <Select
        label={t('entity.status')}
        w={240}
        maw="100%"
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
            {isPhone ? (
              <Stack gap="sm">
                {list.data.rows.map((r) => (
                  <Card key={r.id} withBorder radius="lg" padding="md">
                    <Stack gap="xs">
                      <Group justify="space-between" align="flex-start" wrap="nowrap">
                        <UnstyledButton
                          c="teal.8"
                          fw={700}
                          dir="ltr"
                          onClick={() => setOpen(r)}
                          style={{ wordBreak: 'break-all', textAlign: 'start', minHeight: 44 }}
                        >
                          {r.barcode}
                        </UnstyledButton>
                        {statusBadge(r)}
                      </Group>
                      {r.name && <Text fw={600}>{r.name}</Text>}
                      {contextOf(r).map((line) => (
                        <Text key={line} size="sm" c="dimmed" style={{ wordBreak: 'break-word' }}>
                          {line}
                        </Text>
                      ))}
                      <Group justify="space-between">
                        <Text size="sm">
                          {t('pending.by')}: {r.createdByName}
                        </Text>
                        <Text size="sm" dir="ltr">
                          {t('pending.price')}: {r.price ?? '—'}
                        </Text>
                      </Group>
                      <Button size="md" fullWidth onClick={() => setOpen(r)}>
                        {t('pending.review')}
                      </Button>
                    </Stack>
                  </Card>
                ))}
              </Stack>
            ) : (
              <Table.ScrollContainer minWidth={720}>
                <Table striped highlightOnHover layout="fixed">
                  <Table.Thead>
                    <Table.Tr>
                      <Table.Th w="22%">{t('pending.barcode')}</Table.Th>
                      <Table.Th w="16%">{t('pending.name')}</Table.Th>
                      <Table.Th w="10%">{t('pending.price')}</Table.Th>
                      <Table.Th w="28%">{t('pending.context')}</Table.Th>
                      <Table.Th w="12%">{t('pending.by')}</Table.Th>
                      <Table.Th w="12%">{t('entity.status')}</Table.Th>
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {list.data.rows.map((r) => (
                      <Table.Tr key={r.id}>
                        <Table.Td dir="ltr" style={{ wordBreak: 'break-all' }}>
                          <UnstyledButton c="teal.8" td="underline" onClick={() => setOpen(r)}>
                            {r.barcode}
                          </UnstyledButton>
                        </Table.Td>
                        <Table.Td style={{ wordBreak: 'break-word' }}>{r.name}</Table.Td>
                        <Table.Td dir="ltr">{r.price ?? '—'}</Table.Td>
                        <Table.Td style={{ wordBreak: 'break-word' }}>
                          {contextOf(r).join(' · ') || '—'}
                        </Table.Td>
                        <Table.Td style={{ wordBreak: 'break-word' }}>{r.createdByName}</Table.Td>
                        <Table.Td>{statusBadge(r)}</Table.Td>
                      </Table.Tr>
                    ))}
                  </Table.Tbody>
                </Table>
              </Table.ScrollContainer>
            )}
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
