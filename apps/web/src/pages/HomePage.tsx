import {
  Alert,
  Anchor,
  Badge,
  Card,
  Group,
  Progress,
  SimpleGrid,
  Skeleton,
  Stack,
  Text,
  Title,
} from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import type React from 'react';
import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { api } from '../api/client';
import { errorKey } from '../api/errors';
import { useAuth, usePermission } from '../auth/AuthProvider';
import { TASK_STATUSES } from '../features/tasks/types';
import type { TaskStatus } from '../features/tasks/types';

interface Summary {
  counts: Record<TaskStatus, number>;
  dueToStart: number;
  inProgress: {
    id: string;
    taskNo: number;
    title: string;
    warehouseName: string;
    blindCount: boolean;
    // null في مهمة عمياء لغير read_all: يُخفى التقدم. Null on a blind task without read_all: progress is hidden.
    balancesCount: number | null;
    countedItems: number | null;
    unknownPending: number;
    scopeItemsCount: number | null;
  }[];
}

const STATUS_COLOR: Record<TaskStatus, string> = {
  draft: 'gray',
  in_progress: 'brand',
  closed: 'green',
  cancelled: 'orange',
};

const STATUS_ACCENT: Record<TaskStatus, string> = {
  draft: '#94a89d',
  in_progress: '#e9ae2e',
  closed: '#067a52',
  cancelled: '#e8590c',
};

const tasksSearch = (status: TaskStatus) =>
  ({ page: 1, q: '', status, warehouseId: '', sort: 'taskNo', dir: 'desc' }) as const;

// اللوحة: كل بطاقة تظهر بصلاحيتها فقط، والأرقام من الخادم بنفس قواعد رؤية القائمة.
// Dashboard: each card shows only with its permission, and the numbers come from the server under the list's visibility rules.
const TasksOverview = () => {
  const { t } = useTranslation();
  const q = useQuery({
    queryKey: ['tasks-summary'],
    queryFn: async () => (await api.get<Summary>('/tasks/summary')).data,
  });
  if (q.isPending) return <Skeleton height={120} />;
  if (q.isError) return <Alert color="red">{t(errorKey(q.error))}</Alert>;
  const s = q.data;
  return (
    <Stack>
      <Title order={2} size="h3">
        {t('home.tasksTitle')}
      </Title>
      {s.dueToStart > 0 && (
        <Alert color="orange" role="status">
          {t('home.due', { count: s.dueToStart })}
        </Alert>
      )}
      <SimpleGrid cols={{ base: 2, sm: 4 }}>
        {TASK_STATUSES.map((st) => (
          <Card
            key={st}
            withBorder
            className="stat-card"
            style={{ '--stat-accent': STATUS_ACCENT[st] } as React.CSSProperties}
          >
            <Stack gap={4}>
              <Badge color={STATUS_COLOR[st]} variant="light" w="fit-content">
                {t(`tasks.status.${st}`)}
              </Badge>
              <Anchor
                fz={28}
                fw={700}
                renderRoot={(props) => <Link to="/tasks" search={tasksSearch(st)} {...props} />}
              >
                {s.counts[st]}
              </Anchor>
            </Stack>
          </Card>
        ))}
      </SimpleGrid>
      {s.inProgress.length > 0 && (
        <Stack gap="xs">
          <Title order={3} size="h4">
            {t('home.running')}
          </Title>
          {s.inProgress.map((k) => {
            const pct =
              k.countedItems !== null && k.balancesCount !== null && k.balancesCount > 0
                ? Math.min(100, Math.round((k.countedItems / k.balancesCount) * 100))
                : null;
            return (
              <Card key={k.id} withBorder>
                <Stack gap={6}>
                  <Group justify="space-between">
                    <Anchor
                      renderRoot={(props) => (
                        <Link to="/tasks/$id" params={{ id: k.id }} {...props} />
                      )}
                    >
                      {`#${k.taskNo} ${k.title}`}
                    </Anchor>
                    <Text size="sm" c="dimmed">
                      {k.warehouseName}
                    </Text>
                  </Group>
                  {(k.unknownPending ?? 0) > 0 && (
                    <Text size="sm" c="orange">
                      {t('home.unknownPending', { count: k.unknownPending })}
                    </Text>
                  )}
                  {k.scopeItemsCount != null && (
                    <Text size="sm" c="dimmed">
                      {t('home.scopeItems', { count: k.scopeItemsCount })}
                    </Text>
                  )}
                  {k.countedItems === null || k.balancesCount === null ? (
                    <Text size="sm" c="dimmed">
                      {t('home.blindHidden')}
                    </Text>
                  ) : pct === null ? (
                    <Text size="sm">{t('home.countedOnly', { count: k.countedItems })}</Text>
                  ) : (
                    <>
                      <Progress
                        value={pct}
                        aria-label={t('home.progressLabel', { title: k.title })}
                      />
                      <Text size="sm">
                        {t('home.progress', {
                          counted: k.countedItems,
                          total: k.balancesCount,
                          pct,
                        })}
                      </Text>
                    </>
                  )}
                </Stack>
              </Card>
            );
          })}
        </Stack>
      )}
    </Stack>
  );
};

const PendingOverview = () => {
  const { t } = useTranslation();
  const q = useQuery({
    queryKey: ['pending-summary'],
    queryFn: async () => {
      const r = await api.get<unknown[]>('/pending-items?status=pending&page=1&pageSize=1');
      return Number((r.meta as { total?: number }).total ?? 0);
    },
  });
  if (q.isPending || q.isError) return null;
  return (
    <Card withBorder>
      <Group justify="space-between">
        <Text>{t('home.pending', { count: q.data })}</Text>
        {q.data > 0 && (
          <Anchor
            renderRoot={(props) => (
              <Link to="/pending-items" search={{ page: 1, status: 'pending' }} {...props} />
            )}
          >
            {t('home.review')}
          </Anchor>
        )}
      </Group>
    </Card>
  );
};

export const HomePage = () => {
  const { t } = useTranslation();
  const { state } = useAuth();
  const canTasks = usePermission('inventory.task.read');
  const canPending = usePermission('inventory.pending_item.read');
  if (state.status !== 'authed') return null;
  return (
    <Stack gap="lg">
      <section className="hero-band">
        <Stack gap={6} style={{ position: 'relative', zIndex: 1 }}>
          <Title order={1} size="h1" c="white">
            {t('home.welcome', { name: state.user.displayName })}
          </Title>
          <Text size="lg" c="rgba(255,255,255,0.88)">
            {t('home.title')} · {t('home.company', { code: state.companyCode })}
          </Text>
          <Text size="sm" c="rgba(255,255,255,0.75)">
            {t('home.permissions', { count: state.permissions.size })}
          </Text>
        </Stack>
      </section>
      {canTasks && <TasksOverview />}
      {canPending && <PendingOverview />}
    </Stack>
  );
};
