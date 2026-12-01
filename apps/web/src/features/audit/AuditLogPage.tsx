import {
  Alert,
  Group,
  Pagination,
  Select,
  Skeleton,
  Stack,
  Table,
  Text,
  Title,
} from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import { errorKey } from '../../api/errors';
import { formatDateTime } from '../../format';
import type { PageMeta } from '../warehouses/types';
import { AUDIT_GROUPS, KNOWN_ACTIONS } from './types';
import type { AuditEntry, AuditSearch } from './types';

const PAGE_SIZE = 25;

// خلاصة قصيرة من التفاصيل المعروفة فقط؛ لا نعرض JSON خاماً. A short summary of known details only; never raw JSON.
const summary = (d: Record<string, unknown> | null, t: TFunction): string => {
  if (!d) return '—';
  const parts: string[] = [];
  if (typeof d['taskNo'] === 'number' || typeof d['taskNo'] === 'string')
    parts.push(t('audit.d.taskNo', { n: String(d['taskNo']) }));
  if (typeof d['barcode'] === 'string') parts.push(t('audit.d.barcode', { v: d['barcode'] }));
  if (typeof d['items'] === 'number') parts.push(t('audit.d.items', { n: d['items'] }));
  if (typeof d['reason'] === 'string') parts.push(t('audit.d.reason', { v: d['reason'] }));
  if (typeof d['name'] === 'string') parts.push(t('audit.d.name', { v: d['name'] }));
  return parts.length ? parts.join(' · ') : '—';
};

export const AuditLogPage = ({
  search,
  onSearch,
}: {
  search: AuditSearch;
  onSearch: (next: Partial<AuditSearch>) => void;
}) => {
  const { t, i18n } = useTranslation();
  const list = useQuery({
    queryKey: ['audit-log', search],
    queryFn: async () => {
      const p = new URLSearchParams({ page: String(search.page), pageSize: String(PAGE_SIZE) });
      if (search.group !== 'all') p.set('action', search.group);
      const r = await api.get<AuditEntry[]>(`/audit-log?${p.toString()}`);
      return { rows: r.data, meta: r.meta as unknown as PageMeta };
    },
  });
  const label = (action: string): string =>
    (KNOWN_ACTIONS as readonly string[]).includes(action)
      ? t(`audit.action.${action.replace('.', '_')}`)
      : action;

  return (
    <Stack>
      <Title order={1} size="h2">
        {t('audit.title')}
      </Title>
      <Text c="dimmed" size="sm">
        {t('audit.hint')}
      </Text>
      <Select
        label={t('audit.group')}
        w={240}
        allowDeselect={false}
        data={[
          { value: 'all', label: t('entity.all') },
          ...AUDIT_GROUPS.map((g) => ({ value: g, label: t(`audit.groups.${g}`) })),
        ]}
        value={search.group}
        onChange={(v) => onSearch({ group: (v ?? 'all') as AuditSearch['group'], page: 1 })}
      />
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
                    <Table.Th>{t('audit.when')}</Table.Th>
                    <Table.Th>{t('audit.who')}</Table.Th>
                    <Table.Th>{t('audit.what')}</Table.Th>
                    <Table.Th>{t('audit.details')}</Table.Th>
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {list.data.rows.map((r) => (
                    <Table.Tr key={r.id}>
                      <Table.Td>{formatDateTime(r.createdAt, i18n.language)}</Table.Td>
                      <Table.Td>{r.actorName ?? '—'}</Table.Td>
                      <Table.Td>{label(r.action)}</Table.Td>
                      <Table.Td>{summary(r.details, t)}</Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
            </Table.ScrollContainer>
            {list.data.rows.length === 0 && <Text c="dimmed">{t('audit.empty')}</Text>}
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
    </Stack>
  );
};
