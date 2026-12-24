import { Alert, Badge, Button, Card, Group, Stack, Text, Title } from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { PosCountSendView } from '@inventory/shared';
import { api } from '../../api/client';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { posError } from './pos-error';

const COLOR = { pending: 'orange', open: 'blue', closed: 'teal', cancelled: 'gray' } as const;

// إرسال نتائج مهمة مغلقة إلى نقطة البيع ومتابعة حالتها هناك. لا يظهر إن لم يكن مستودع المهمة مربوطاً.
// Send a closed task's results to the POS and follow their state there. Hidden when the task's warehouse is not linked.
export const PosSendPanel = ({
  taskId,
  damaged,
  unknownBarcodes,
}: {
  taskId: string;
  damaged: string;
  unknownBarcodes: number;
}) => {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const [confirming, confirm] = useDisclosure();
  const [error, setError] = useState<string | null>(null);
  const path = `/pos-sync/tasks/${taskId}/counts`;
  const queryKey = ['pos-sync', 'counts', taskId];
  const view = useQuery({
    queryKey,
    queryFn: async () => (await api.get<PosCountSendView>(path)).data,
    retry: false,
  });
  const send = useMutation({
    mutationFn: async () => (await api.post<PosCountSendView>(path)).data,
    onSuccess: (r) => {
      setError(null);
      queryClient.setQueryData(queryKey, r);
    },
    onError: (e) => {
      setError(posError(e, t));
      void queryClient.invalidateQueries({ queryKey });
    },
    onSettled: confirm.close,
  });
  const v = view.data;
  if (!v || (!v.available && v.status === null)) return null;
  const sendable =
    v.available && (v.status === null || v.status === 'pending' || v.status === 'cancelled');
  const message = [
    t('posSend.confirm'),
    ...(Number(damaged) > 0 ? [t('posSend.confirmDamaged', { qty: damaged })] : []),
    ...(unknownBarcodes > 0 ? [t('posSend.confirmUnknown', { count: unknownBarcodes })] : []),
  ].join(' ');
  return (
    <Card withBorder>
      <Stack gap="xs">
        <Group justify="space-between">
          <Group gap="xs">
            <Title order={2} size="h4">
              {t('posSend.title')}
            </Title>
            {v.status && <Badge color={COLOR[v.status]}>{t(`posSend.status_${v.status}`)}</Badge>}
          </Group>
          {sendable && (
            <Button loading={send.isPending} onClick={confirm.open}>
              {t(v.status === null ? 'posSend.send' : 'posSend.resend')}
            </Button>
          )}
        </Group>
        <Text size="sm" c="dimmed">
          {t(v.status === 'pending' ? 'posSend.pendingHint' : 'posSend.hint')}
        </Text>
        {v.sentAt && (
          <Text size="sm">
            {t('posSend.sent', {
              items: v.items,
              when: new Date(v.sentAt).toLocaleString(i18n.language),
              by: v.sentBy ?? '—',
            })}
          </Text>
        )}
        {v.documentNumber && (
          <Text size="sm">{t('posSend.document', { number: v.documentNumber })}</Text>
        )}
        {v.skipped.length > 0 && (
          <Alert color="orange" title={t('posSend.skipped', { count: v.skipped.length })}>
            <Text size="sm">{t('posSend.skippedHint')}</Text>
            <Text size="sm">
              {v.skipped.slice(0, 20).join('، ')}
              {v.skipped.length > 20 && ' …'}
            </Text>
          </Alert>
        )}
        {error && (
          <Alert color="red" role="alert">
            {error}
          </Alert>
        )}
      </Stack>
      <ConfirmDialog
        opened={confirming}
        title={t('posSend.title')}
        message={message}
        confirmLabel={t(v.status === null || !sendable ? 'posSend.send' : 'posSend.resend')}
        loading={send.isPending}
        onConfirm={() => send.mutate()}
        onClose={confirm.close}
      />
    </Card>
  );
};
