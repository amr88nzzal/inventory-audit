import {
  Accordion,
  Alert,
  Badge,
  Button,
  Card,
  Group,
  Progress,
  SimpleGrid,
  Skeleton,
  Stack,
  Text,
  Title,
} from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { api, ApiError } from '../../api/client';
import { errorKey } from '../../api/errors';
import { usePermission } from '../../auth/AuthProvider';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { Icon } from '../../components/icons';
import type { IconName } from '../../components/icons';
import { formatDateTime } from '../../format';
import { parseBalancesSearch } from './TaskBalancesPage';
import { parseResultsSearch } from './TaskResultsPage';
import { parseScansSearch } from './TaskScansPage';
import { StatusBadge } from './StatusBadge';
import { ExportBadge } from './ExportBadge';
import { TASK_ERRORS, TaskFormModal } from './TaskFormModal';
import type { Task } from './types';

// تقدم المهمة الجارية من ملخص الخادم نفسه، بقواعد إخفاء الجرد الأعمى ذاتها.
// Running-task progress from the server summary, under the same blind-count hiding rules.
interface SummaryProgress {
  inProgress: {
    id: string;
    balancesCount: number | null;
    countedItems: number | null;
    unknownPending: number;
  }[];
}

export const TaskDetailPage = ({ id }: { id: string }) => {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const canUpdate = usePermission('inventory.task.update');
  const canStart = usePermission('inventory.task.start');
  const canCancel = usePermission('inventory.task.cancel');
  const seeAll = usePermission('inventory.task.read_all');
  const canScan = usePermission('inventory.task.scan');
  const [editing, editCtl] = useDisclosure();
  const [starting, startCtl] = useDisclosure();
  const [cancelling, cancelCtl] = useDisclosure();

  const q = useQuery({
    queryKey: ['task', id],
    queryFn: async () => (await api.get<Task>(`/tasks/${id}`)).data,
    retry: false,
  });
  const summary = useQuery({
    queryKey: ['tasks-summary'],
    queryFn: async () => (await api.get<SummaryProgress>('/tasks/summary')).data,
    enabled: q.data?.status === 'in_progress',
    retry: false,
  });
  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ['task', id] });
    await qc.invalidateQueries({ queryKey: ['tasks'] });
    await qc.invalidateQueries({ queryKey: ['tasks-summary'] });
  };
  const save = useMutation({
    mutationFn: (payload: Record<string, unknown>) => api.patch(`/tasks/${id}`, payload),
    onSuccess: refresh,
  });
  const start = useMutation({
    mutationFn: (version: number) => api.post(`/tasks/${id}/start`, { version }),
    onSuccess: async () => {
      startCtl.close();
      await refresh();
    },
  });
  const cancel = useMutation({
    mutationFn: (version: number) => api.post(`/tasks/${id}/cancel`, { version }),
    onSuccess: async () => {
      cancelCtl.close();
      await refresh();
    },
  });
  const reloadOnConflict = (e: unknown) => {
    if (e instanceof ApiError && e.code === 'VERSION_CONFLICT') void refresh();
  };

  const backButton = (
    <Button
      component={Link}
      to="/tasks"
      variant="subtle"
      color="gray"
      leftSection={
        <span className="flip-rtl">
          <Icon name="back" size={20} />
        </span>
      }
      style={{ alignSelf: 'flex-start', minHeight: 48 }}
    >
      {t('tasks.back')}
    </Button>
  );

  if (q.isError)
    return (
      <Stack>
        {backButton}
        <Alert color="red">
          {t(
            q.error instanceof ApiError && q.error.status === 404
              ? 'tasks.notFound'
              : errorKey(q.error),
          )}
        </Alert>
      </Stack>
    );
  if (!q.data) return <Skeleton height={220} radius="lg" />;
  const k = q.data;
  const draft = k.status === 'draft';
  const running = k.status === 'in_progress';
  const noAssignees = k.assignees.length === 0;
  const yes = (b: boolean) => t(b ? 'common.yes' : 'common.no');
  const prog = summary.data?.inProgress.find((x) => x.id === id);
  const pct =
    prog && prog.countedItems !== null && prog.balancesCount !== null && prog.balancesCount > 0
      ? Math.min(100, Math.round((prog.countedItems / prog.balancesCount) * 100))
      : null;
  const restricted =
    (k.scopeCategories?.length ?? 0) > 0 ||
    (k.scopeSuppliers?.length ?? 0) > 0 ||
    (k.scopeLocationIds?.length ?? 0) > 0 ||
    (k.scopeItemIds?.length ?? 0) > 0;

  const fields: [string, string][] = [
    [t('tasks.warehouse'), k.warehouseName],
    [t('tasks.startsAt'), formatDateTime(k.startsAt, i18n.language)],
    [t('tasks.blindCount'), yes(k.blindCount)],
    [t('tasks.aggregateLocations'), yes(k.aggregateLocations)],
    ...(k.tolerancePct !== null
      ? [[t('tasks.tolerancePct'), k.tolerancePct] as [string, string]]
      : []),
    [t('tasks.scopeCategories'), k.scopeCategories?.join('، ') ?? t('tasks.scopeAll')],
    [t('tasks.scopeSuppliers'), k.scopeSuppliers?.join('، ') ?? t('tasks.scopeAll')],
    [
      t('tasks.scopeLocations'),
      (k.scopeLocationIds ?? []).length > 0
        ? t('tasks.scopeCount', { count: (k.scopeLocationIds ?? []).length })
        : t('tasks.scopeNone'),
    ],
    [
      t('tasks.scopeItems'),
      (k.scopeItemIds ?? []).length > 0
        ? t('tasks.scopeCount', { count: (k.scopeItemIds ?? []).length })
        : t('tasks.scopeNone'),
    ],
    ...(k.balancesCount !== null
      ? [
          [t('tasks.balances'), t('tasks.balancesCount', { count: k.balancesCount })] as [
            string,
            string,
          ],
        ]
      : []),
    [t('tasks.startedAt'), formatDateTime(k.startedAt, i18n.language)],
    [t('tasks.closedAt'), formatDateTime(k.closedAt, i18n.language)],
    [t('tasks.cancelledAt'), formatDateTime(k.cancelledAt, i18n.language)],
  ];

  // بطاقة إجراء ثانوي: أيقونة وعنوان وشرح قصير، هدف لمس كبير، لا رابط مسطّر.
  // Secondary action card: icon, title and a short hint, a large touch target, never an underlined link.
  const actionInner = (icon: IconName, label: string, hint: string) => (
    <>
      <span className="task-action-icon" aria-hidden="true">
        <Icon name={icon} size={26} />
      </span>
      <Stack gap={2}>
        <Text fw={800}>{label}</Text>
        <Text size="sm" c="dimmed">
          {hint}
        </Text>
      </Stack>
    </>
  );

  return (
    <Stack gap="md" maw={980} mx="auto" w="100%">
      {backButton}

      <Card className="count-hero" padding="lg">
        <Stack gap="sm">
          <Group justify="space-between" align="flex-start" wrap="wrap">
            <Stack gap={4}>
              <Text size="sm" fw={700} style={{ color: 'var(--gold-400)' }}>
                {t('tasks.detailTitle')} · #{k.taskNo}
              </Text>
              <Title order={1} size="h2" style={{ color: '#fff' }}>
                {k.title}
              </Title>
            </Stack>
            <Group gap="xs">
              <StatusBadge status={k.status} />
              <ExportBadge state={k.exportState} />
            </Group>
          </Group>
          <Group gap="xs">
            <Badge variant="white" color="dark" leftSection={<Icon name="warehouse" size={15} />}>
              {k.warehouseName}
            </Badge>
            {k.startsAt && (
              <Badge variant="white" color="dark" leftSection={<Icon name="calendar" size={15} />}>
                {formatDateTime(k.startsAt, i18n.language)}
              </Badge>
            )}
            <Badge variant="white" color="dark" leftSection={<Icon name="users" size={15} />}>
              {t('tasks.assigneesCount', { count: k.assignees.length })}
            </Badge>
          </Group>
          {running && prog && (
            <Stack gap={6}>
              <Group justify="space-between">
                <Text size="sm" fw={700}>
                  {t('tasks.progressTitle')}
                </Text>
                {pct !== null && (
                  <Text size="sm" fw={800}>
                    {pct}%
                  </Text>
                )}
              </Group>
              {prog.countedItems === null || prog.balancesCount === null ? (
                <Text size="sm">{t('home.blindHidden')}</Text>
              ) : pct === null ? (
                <Text size="sm">{t('home.countedOnly', { count: prog.countedItems })}</Text>
              ) : (
                <>
                  <Progress
                    value={pct}
                    color="gold"
                    aria-label={t('home.progressLabel', { title: k.title })}
                  />
                  <Text size="sm">
                    {t('home.progress', {
                      counted: prog.countedItems,
                      total: prog.balancesCount,
                      pct,
                    })}
                  </Text>
                </>
              )}
              {prog.unknownPending > 0 && (
                <Badge color="orange" variant="filled" w="fit-content">
                  {t('home.unknownPending', { count: prog.unknownPending })}
                </Badge>
              )}
            </Stack>
          )}
        </Stack>
      </Card>

      {running && canScan && (
        <Button
          renderRoot={(props) => <Link to="/tasks/$id/count" params={{ id }} {...props} />}
          size="xl"
          leftSection={<Icon name="scan" size={28} />}
          style={{ minHeight: 64, fontSize: '1.125rem' }}
        >
          {t('tasks.continueCount')}
        </Button>
      )}
      {draft && canStart && (
        <Stack gap={4}>
          <Button
            size="xl"
            leftSection={<Icon name="play" size={26} />}
            style={{ minHeight: 64, fontSize: '1.125rem' }}
            onClick={startCtl.open}
            disabled={noAssignees}
          >
            {t('tasks.start')}
          </Button>
          {noAssignees && (
            <Text size="sm" c="orange" ta="center">
              {t('tasks.startNeedsAssignees')}
            </Text>
          )}
        </Stack>
      )}
      {k.status === 'closed' && seeAll && (
        <Button
          renderRoot={(props) => (
            <Link
              to="/tasks/$id/results"
              params={{ id }}
              search={parseResultsSearch({})}
              {...props}
            />
          )}
          size="xl"
          leftSection={<Icon name="chart" size={26} />}
          style={{ minHeight: 64, fontSize: '1.125rem' }}
        >
          {t('tasks.resultsLink')}
        </Button>
      )}
      {running && (
        <Alert color="brand" variant="light">
          {t('tasks.frozenNote')}
        </Alert>
      )}

      <Stack gap="xs">
        <Title order={2} size="h4">
          {t('tasks.actions')}
        </Title>
        <SimpleGrid cols={{ base: 1, xs: 2, md: 3 }} spacing="sm">
          <Card
            className="task-action-card"
            padding="md"
            renderRoot={(props) => (
              <Link
                to="/tasks/$id/balances"
                params={{ id }}
                search={parseBalancesSearch({})}
                {...props}
                aria-label={t('tasks.balancesLink')}
              />
            )}
          >
            {actionInner('audit', t('tasks.balancesLink'), t('tasks.balancesHint'))}
          </Card>
          <Card
            className="task-action-card"
            padding="md"
            renderRoot={(props) => (
              <Link
                to="/tasks/$id/scans"
                params={{ id }}
                search={parseScansSearch({})}
                {...props}
              />
            )}
          >
            {actionInner('barcode', t('tasks.scansLink'), t('tasks.scansHint'))}
          </Card>
          {seeAll && k.status !== 'draft' && k.status !== 'cancelled' && (
            <Card
              className="task-action-card"
              padding="md"
              renderRoot={(props) => (
                <Link
                  to="/tasks/$id/results"
                  params={{ id }}
                  search={parseResultsSearch({})}
                  {...props}
                  aria-label={t('tasks.resultsLink')}
                />
              )}
            >
              {actionInner('chart', t('tasks.resultsLink'), t('tasks.resultsHint'))}
            </Card>
          )}
          {draft && canUpdate && (
            <Card
              component="button"
              type="button"
              className="task-action-card"
              padding="md"
              onClick={editCtl.open}
              aria-label={t('common.edit')}
            >
              {actionInner('pencil', t('common.edit'), t('tasks.editHint'))}
            </Card>
          )}
        </SimpleGrid>
      </Stack>

      <Card padding="md">
        <Stack gap="sm">
          <Title order={2} size="h4">
            {t('tasks.quickSummary')}
          </Title>
          <Group gap="xs">
            <Badge
              size="lg"
              variant="light"
              color={k.blindCount ? 'violet' : 'gray'}
              leftSection={<Icon name="eyeOff" size={16} />}
            >
              {t(k.blindCount ? 'tasks.blindBadge' : 'tasks.openBadge')}
            </Badge>
            <Badge size="lg" variant="light" color="brand">
              {t(k.aggregateLocations ? 'tasks.aggregateBadge' : 'tasks.perLocationBadge')}
            </Badge>
            {k.balancesCount !== null && (
              <Badge size="lg" variant="light" color={k.balancesCount > 0 ? 'green' : 'orange'}>
                {k.balancesCount > 0
                  ? t('tasks.snapshotBadge', { count: k.balancesCount })
                  : t('tasks.noSnapshotBadge')}
              </Badge>
            )}
            <Badge size="lg" variant="light" color={restricted ? 'gold' : 'gray'}>
              {t(restricted ? 'tasks.scopeBadge' : 'tasks.allScopeBadge')}
            </Badge>
          </Group>
          <Stack gap="xs">
            <Text fw={800}>{t('tasks.assignees')}</Text>
            {noAssignees ? (
              <Text c="dimmed">{t('tasks.noAssigneesYet')}</Text>
            ) : (
              <Group gap="xs">
                {k.assignees.map((a) => (
                  <span key={a.userId} className="user-chip">
                    <span className="user-avatar" aria-hidden="true">
                      {a.displayName.trim().charAt(0)}
                    </span>
                    {a.displayName}
                  </span>
                ))}
              </Group>
            )}
          </Stack>
        </Stack>
      </Card>

      <Accordion variant="separated" radius="lg">
        <Accordion.Item value="details">
          <Accordion.Control style={{ minHeight: 56 }}>
            <Text fw={800}>{t('tasks.moreDetails')}</Text>
          </Accordion.Control>
          <Accordion.Panel>
            <dl className="task-detail-grid">
              {fields.map(([label, value]) => (
                <div key={label} className="task-detail-row">
                  <dt>
                    <Text c="dimmed" size="sm">
                      {label}
                    </Text>
                  </dt>
                  <dd>
                    <Text fw={600}>{value}</Text>
                  </dd>
                </div>
              ))}
            </dl>
          </Accordion.Panel>
        </Accordion.Item>
      </Accordion>

      {k.notes && (
        <Card padding="md">
          <Title order={2} size="h4">
            {t('tasks.notes')}
          </Title>
          <Text mt="xs">{k.notes}</Text>
        </Card>
      )}
      {k.closingNote && (
        <Card padding="md">
          <Title order={2} size="h4">
            {t('tasks.closingNote')}
          </Title>
          <Text mt="xs">{k.closingNote}</Text>
        </Card>
      )}

      {(draft || running) && canCancel && (
        <Card padding="md" style={{ borderColor: 'var(--mantine-color-red-3)' }}>
          <Group justify="space-between" wrap="wrap" gap="sm">
            <Stack gap={2}>
              <Text fw={800} c="red">
                {t('tasks.dangerZone')}
              </Text>
              <Text size="sm" c="dimmed">
                {t('tasks.cancelHint')}
              </Text>
            </Stack>
            <Button
              color="red"
              variant="outline"
              leftSection={<Icon name="x" size={18} />}
              style={{ minHeight: 48 }}
              onClick={cancelCtl.open}
            >
              {t('tasks.cancel')}
            </Button>
          </Group>
        </Card>
      )}

      <TaskFormModal
        opened={editing}
        mode="edit"
        task={k}
        onSubmit={async (payload) => {
          try {
            await save.mutateAsync(payload);
          } catch (e) {
            reloadOnConflict(e);
            throw e;
          }
          editCtl.close();
        }}
        onClose={editCtl.close}
      />
      <ConfirmDialog
        opened={starting}
        title={t('tasks.startTitle')}
        message={t('tasks.startMessage', { count: k.assignees.length })}
        confirmLabel={t('tasks.start')}
        loading={start.isPending}
        error={start.isError ? t(errorKey(start.error, TASK_ERRORS)) : null}
        onConfirm={() => start.mutate(k.version, { onError: reloadOnConflict })}
        onClose={() => {
          start.reset();
          startCtl.close();
        }}
      />
      <ConfirmDialog
        opened={cancelling}
        title={t('tasks.cancelTitle')}
        message={t(draft ? 'tasks.cancelDraftMessage' : 'tasks.cancelRunningMessage')}
        confirmLabel={t('tasks.cancel')}
        loading={cancel.isPending}
        error={cancel.isError ? t(errorKey(cancel.error, TASK_ERRORS)) : null}
        onConfirm={() => cancel.mutate(k.version, { onError: reloadOnConflict })}
        onClose={() => {
          cancel.reset();
          cancelCtl.close();
        }}
      />
    </Stack>
  );
};
