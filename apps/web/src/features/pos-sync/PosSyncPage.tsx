import {
  Alert,
  Badge,
  Button,
  Card,
  Group,
  PasswordInput,
  Select,
  Stack,
  Switch,
  Table,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { PosConnectionView, PosSyncCounts, PosSyncRunView } from '@inventory/shared';
import { ApiError, api } from '../../api/client';
import { errorKey } from '../../api/errors';
import { usePermission } from '../../auth/AuthProvider';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import type { Task } from '../tasks/types';

// أخطاء نقطة البيع تأتي عربية من الخادم فتُعرض كما هي؛ غيرها بمفتاح ترجمة.
// POS errors arrive in Arabic from the server and show as-is; others by i18n key.
const posError = (err: unknown, t: (k: string) => string): string =>
  err instanceof ApiError && err.code.startsWith('POS_') ? err.message : t(errorKey(err));

const CountsTable = ({ counts }: { counts: PosSyncCounts }) => {
  const { t } = useTranslation();
  const rows: [string, { created: number; updated: number; unchanged: number }][] = [
    [t('posSync.warehouses'), counts.warehouses],
    [t('posSync.units'), counts.units],
    [t('posSync.categories'), counts.categories],
    [t('posSync.suppliers'), counts.suppliers],
    [t('posSync.items'), counts.items],
  ];
  return (
    <Stack gap="xs">
      <Table withTableBorder>
        <Table.Thead>
          <Table.Tr>
            <Table.Th>{t('posSync.sync')}</Table.Th>
            <Table.Th>{t('posSync.created')}</Table.Th>
            <Table.Th>{t('posSync.updated')}</Table.Th>
            <Table.Th>{t('posSync.unchanged')}</Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {rows.map(([label, c]) => (
            <Table.Tr key={label}>
              <Table.Td>{label}</Table.Td>
              <Table.Td>{c.created}</Table.Td>
              <Table.Td>{c.updated}</Table.Td>
              <Table.Td>{c.unchanged}</Table.Td>
            </Table.Tr>
          ))}
          <Table.Tr>
            <Table.Td>{t('posSync.deactivated')}</Table.Td>
            <Table.Td colSpan={3}>{counts.items.deactivated}</Table.Td>
          </Table.Tr>
        </Table.Tbody>
      </Table>
      {counts.conflicts.length > 0 ? (
        <Alert color="orange" title={t('posSync.conflicts')}>
          {counts.conflicts.map((c) => (
            <Text key={`${c.itemCode}-${c.barcode}`} size="sm">
              {c.itemCode} — {c.barcode}: {c.reason}
            </Text>
          ))}
        </Alert>
      ) : (
        <Text size="sm" c="dimmed">
          {t('posSync.noConflicts')}
        </Text>
      )}
      {counts.skipped.length > 0 && (
        <Alert color="gray" title={t('posSync.skipped')}>
          {counts.skipped.map((s) => (
            <Text key={`${s.itemCode}-${s.reason}`} size="sm">
              {s.itemCode}: {s.reason}
            </Text>
          ))}
        </Alert>
      )}
    </Stack>
  );
};

// شاشة ربط نقطة البيع: إعدادات مشفّرة المفتاح، اختبار، معاينة ثم تطبيق، أرصدة
// مهمة مسودة، وسجل مزامنة. POS link screen: encrypted-key settings, test,
// preview then apply, draft-task balances, and the sync log.
export const PosSyncPage = () => {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const canConfigure = usePermission('inventory.pos.configure');
  const canSync = usePermission('inventory.pos.sync');
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [enabled, setEnabled] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [counts, setCounts] = useState<PosSyncCounts | null>(null);
  const [confirmApply, setConfirmApply] = useState(false);
  const [taskId, setTaskId] = useState<string | null>(null);

  const connection = useQuery({
    queryKey: ['pos-sync', 'connection'],
    queryFn: async () => (await api.get<PosConnectionView>('/pos-sync/connection')).data,
    enabled: canConfigure,
  });
  const runs = useQuery({
    queryKey: ['pos-sync', 'runs'],
    queryFn: async () => (await api.get<PosSyncRunView[]>('/pos-sync/runs')).data,
    enabled: canSync,
  });
  const tasks = useQuery({
    queryKey: ['tasks', 'draft-for-pos'],
    queryFn: async () => (await api.get<Task[]>('/tasks?status=draft&pageSize=100')).data,
    enabled: canSync,
  });

  useEffect(() => {
    if (connection.data?.configured) {
      setBaseUrl(connection.data.baseUrl ?? '');
      setEnabled(connection.data.enabled);
    }
  }, [connection.data]);

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['pos-sync'] });
  };
  const fail = (e: unknown) => setError(posError(e, t));

  const save = useMutation({
    mutationFn: async () =>
      (
        await api.put<PosConnectionView>('/pos-sync/connection', {
          baseUrl,
          ...(apiKey ? { apiKey } : {}),
          enabled,
        })
      ).data,
    onSuccess: () => {
      setApiKey('');
      setError(null);
      setNotice(t('posSync.saved'));
      refresh();
    },
    onError: fail,
  });
  const test = useMutation({
    mutationFn: async () => (await api.post<{ tenantName: string | null }>('/pos-sync/test')).data,
    onSuccess: (r) => {
      setError(null);
      setNotice(t('posSync.testOk', { name: r.tenantName ?? '' }));
      refresh();
    },
    onError: (e) => {
      fail(e);
      refresh();
    },
  });
  const preview = useMutation({
    mutationFn: async () => (await api.post<PosSyncCounts>('/pos-sync/preview')).data,
    onSuccess: (r) => {
      setError(null);
      setCounts(r);
      refresh();
    },
    onError: (e) => {
      fail(e);
      refresh();
    },
  });
  const apply = useMutation({
    mutationFn: async () => (await api.post<PosSyncCounts>('/pos-sync/apply')).data,
    onSuccess: (r) => {
      setError(null);
      setCounts(r);
      setConfirmApply(false);
      refresh();
    },
    onError: (e) => {
      fail(e);
      setConfirmApply(false);
      refresh();
    },
  });
  const balances = useMutation({
    mutationFn: async () =>
      (
        await api.post<{ bound: number; skipped: number; asOf: string | null }>(
          `/pos-sync/tasks/${taskId}/balances`,
        )
      ).data,
    onSuccess: (r) => {
      setError(null);
      setNotice(
        t('posSync.balancesDone', {
          bound: r.bound,
          skipped: r.skipped,
          asOf: r.asOf ? new Date(r.asOf).toLocaleString(i18n.language) : '—',
        }),
      );
      refresh();
    },
    onError: (e) => {
      fail(e);
      refresh();
    },
  });

  const when = (iso: string | null) =>
    iso ? new Date(iso).toLocaleString(i18n.language) : t('posSync.never');
  const view = connection.data;

  return (
    <Stack>
      <div>
        <Title order={2}>{t('posSync.title')}</Title>
        <Text c="dimmed" size="sm">
          {t('posSync.subtitle')}
        </Text>
      </div>
      {notice && (
        <Alert color="teal" role="status" withCloseButton onClose={() => setNotice(null)}>
          {notice}
        </Alert>
      )}
      {error && (
        <Alert color="red" role="alert" withCloseButton onClose={() => setError(null)}>
          {error}
        </Alert>
      )}

      {canConfigure && (
        <Card withBorder>
          <Stack>
            <Title order={4}>{t('posSync.settings')}</Title>
            {view && !view.configured && <Alert color="blue">{t('posSync.notConfigured')}</Alert>}
            <TextInput
              label={t('posSync.baseUrl')}
              description={t('posSync.baseUrlHint')}
              placeholder="https://pos.amrodev.com"
              dir="ltr"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.currentTarget.value)}
            />
            <PasswordInput
              label={t('posSync.apiKey')}
              description={
                view?.hasApiKey
                  ? `${t('posSync.apiKeySaved', { hint: view.apiKeyHint ?? '' })} — ${t('posSync.apiKeyHint')}`
                  : t('posSync.apiKeyHint')
              }
              value={apiKey}
              onChange={(e) => setApiKey(e.currentTarget.value)}
            />
            <Switch
              label={t('posSync.enabled')}
              checked={enabled}
              onChange={(e) => setEnabled(e.currentTarget.checked)}
            />
            {view?.configured && (
              <Text size="sm" c="dimmed">
                {view.tenantName ? `${t('posSync.tenant')}: ${view.tenantName} · ` : ''}
                {t('posSync.lastTest')}: {when(view.lastTestAt)} · {t('posSync.lastSync')}:{' '}
                {when(view.lastSyncAt)}
              </Text>
            )}
            <Group>
              <Button loading={save.isPending} onClick={() => save.mutate()}>
                {t('posSync.save')}
              </Button>
              <Button
                variant="light"
                loading={test.isPending}
                disabled={!view?.configured}
                onClick={() => test.mutate()}
              >
                {t('posSync.test')}
              </Button>
            </Group>
          </Stack>
        </Card>
      )}

      {canSync && (
        <Card withBorder>
          <Stack>
            <Title order={4}>{t('posSync.sync')}</Title>
            <Group>
              <Button variant="light" loading={preview.isPending} onClick={() => preview.mutate()}>
                {t('posSync.preview')}
              </Button>
              <Button loading={apply.isPending} onClick={() => setConfirmApply(true)}>
                {t('posSync.apply')}
              </Button>
            </Group>
            {counts && <CountsTable counts={counts} />}
          </Stack>
        </Card>
      )}

      {canSync && (
        <Card withBorder>
          <Stack>
            <Title order={4}>{t('posSync.balances')}</Title>
            <Text size="sm" c="dimmed">
              {t('posSync.balancesHint')}
            </Text>
            <Group align="flex-end">
              <Select
                label={t('posSync.task')}
                data={(tasks.data ?? []).map((task) => ({
                  value: task.id,
                  label: `#${task.taskNo} ${task.title} — ${task.warehouseName}`,
                }))}
                value={taskId}
                onChange={setTaskId}
                searchable
                style={{ flex: 1 }}
              />
              <Button
                loading={balances.isPending}
                disabled={!taskId}
                onClick={() => balances.mutate()}
              >
                {t('posSync.fetchBalances')}
              </Button>
            </Group>
          </Stack>
        </Card>
      )}

      {canSync && (
        <Card withBorder>
          <Stack>
            <Title order={4}>{t('posSync.runs')}</Title>
            <Table withTableBorder>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>{t('posSync.kind')}</Table.Th>
                  <Table.Th>{t('posSync.status')}</Table.Th>
                  <Table.Th>{t('posSync.time')}</Table.Th>
                  <Table.Th>{t('posSync.error')}</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {(runs.data ?? []).map((run) => (
                  <Table.Tr key={run.id}>
                    <Table.Td>{t(`posSync.kind_${run.kind}`)}</Table.Td>
                    <Table.Td>
                      <Badge color={run.status === 'ok' ? 'teal' : 'red'}>
                        {run.status === 'ok' ? t('posSync.ok') : t('posSync.failed')}
                      </Badge>
                    </Table.Td>
                    <Table.Td>{when(run.startedAt)}</Table.Td>
                    <Table.Td>{run.error ?? ''}</Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Stack>
        </Card>
      )}

      <ConfirmDialog
        opened={confirmApply}
        title={t('posSync.apply')}
        message={t('posSync.applyConfirm')}
        confirmLabel={t('posSync.apply')}
        loading={apply.isPending}
        onConfirm={() => apply.mutate()}
        onClose={() => setConfirmApply(false)}
      />
    </Stack>
  );
};
