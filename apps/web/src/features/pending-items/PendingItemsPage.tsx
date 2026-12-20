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
import { useEffect, useRef, useState } from 'react';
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
  const pushedRef = useRef(false);
  const isPhone = useMediaQuery('(max-width: 62em)');

  // فتح المراجعة يضيف إدخالًا في سجل التصفح بنفس الرابط، فيغلق زر الرجوع
  // النافذة ويعود للقائمة بمرشحها وموضع تمريرها بدل تجاوزها لصفحة سابقة.
  // Opening the review pushes a same-URL history entry, so Back closes the
  // modal and returns to the list (filter + scroll intact) instead of
  // skipping past it to the previous page.
  const openReview = (r: PendingItem) => {
    setOpen(r);
    window.history.pushState({ pendingReview: r.id }, '', window.location.href);
    pushedRef.current = true;
  };
  const closeReview = () => {
    if (pushedRef.current) {
      pushedRef.current = false;
      window.history.back();
    } else {
      setOpen(null);
    }
  };
  useEffect(() => {
    const onPop = () => {
      pushedRef.current = false;
      setOpen(null);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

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
    <Badge color={STATUS_COLOR[r.status]} variant="light" size={isPhone ? 'sm' : 'lg'}>
      {t(`pending.status.${r.status}`)}
    </Badge>
  );

  return (
    <Stack gap={isPhone ? 'sm' : 'md'}>
      <Title order={1} size={isPhone ? 'h3' : 'h2'}>
        {t('pending.title')}
      </Title>
      <Select
        label={t('entity.status')}
        size={isPhone ? 'sm' : 'md'}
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
              <Stack gap="xs">
                {list.data.rows.map((r) => (
                  <Card key={r.id} withBorder radius="md" padding="xs">
                    <Stack gap={4}>
                      <Group justify="space-between" align="flex-start" wrap="nowrap" gap="xs">
                        <UnstyledButton
                          c="teal.8"
                          fw={700}
                          fz="sm"
                          lh={1.25}
                          dir="ltr"
                          onClick={() => openReview(r)}
                          style={{
                            wordBreak: 'break-all',
                            textAlign: 'start',
                            flex: 1,
                            minWidth: 0,
                          }}
                        >
                          {r.barcode}
                        </UnstyledButton>
                        <span style={{ flexShrink: 0, whiteSpace: 'nowrap' }}>
                          {statusBadge(r)}
                        </span>
                      </Group>
                      <Text size="xs" c="dimmed" lineClamp={2} style={{ wordBreak: 'break-word' }}>
                        {r.name && r.name !== r.barcode && (
                          <Text component="span" size="xs" fw={600} c="var(--mantine-color-text)">
                            {r.name}
                            {contextOf(r).length > 0 ? ' · ' : ''}
                          </Text>
                        )}
                        {contextOf(r).join(' · ')}
                      </Text>
                      <Group justify="space-between" wrap="nowrap" gap="xs">
                        <Text size="xs" style={{ minWidth: 0 }}>
                          {t('pending.by')}: <span>{r.createdByName}</span>
                          {' · '}
                          <span dir="ltr">
                            {t('pending.price')}: {r.price ?? '—'}
                          </span>
                        </Text>
                        <Button
                          size="sm"
                          h={36}
                          px="md"
                          style={{ flexShrink: 0 }}
                          onClick={() => openReview(r)}
                        >
                          {t('pending.review')}
                        </Button>
                      </Group>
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
                          <UnstyledButton c="teal.8" td="underline" onClick={() => openReview(r)}>
                            {r.barcode}
                          </UnstyledButton>
                        </Table.Td>
                        <Table.Td style={{ wordBreak: 'break-word' }}>
                          {r.name !== r.barcode ? r.name : '—'}
                        </Table.Td>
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
      {open && <PendingReviewModal item={open} onClose={closeReview} />}
    </Stack>
  );
};
