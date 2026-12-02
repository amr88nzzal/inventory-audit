import {
  Alert,
  Badge,
  Button,
  Card,
  Group,
  Modal,
  Select,
  Stack,
  Table,
  Text,
  Textarea,
  Title,
} from '@mantine/core';
import { approveVarianceSchema } from '@inventory/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import { errorKey } from '../../api/errors';
import { usePermission } from '../../auth/AuthProvider';
import type { ApprovalItem, ApprovalsData } from './approvals';

const APPROVE_ERRORS = {
  INVALID_REASON: 'variance.invalidReason',
  APPROVAL_NOT_REQUIRED: 'variance.notRequired',
  INVALID_TRANSITION: 'close.notRunning',
  NOT_FOUND: 'tasks.notFound',
  FORBIDDEN: 'common.forbidden',
};

interface Reason {
  id: string;
  name: string;
}

// اعتماد فرق صنف بسبب من القائمة. Approve an item's variance with a reason from the list.
const ApproveModal = ({
  item,
  taskId,
  onClose,
}: {
  item: ApprovalItem | null;
  taskId: string;
  onClose: () => void;
}) => {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [reasonId, setReasonId] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const reasons = useQuery({
    queryKey: ['variance-reasons', 'active'],
    queryFn: async () => (await api.get<Reason[]>('/variance/reasons?active=true')).data,
    enabled: item !== null,
  });
  useEffect(() => {
    if (item) {
      setReasonId(null);
      setNote('');
      setError(null);
    }
  }, [item]);

  const send = useMutation({
    mutationFn: (payload: Record<string, unknown>) =>
      api.post(`/tasks/${taskId}/variance-approvals`, payload),
  });
  const submit = async () => {
    if (!item) return;
    setError(null);
    const payload: Record<string, unknown> = { itemId: item.itemId, reasonId };
    if (note.trim()) payload['note'] = note.trim();
    if (!approveVarianceSchema.safeParse(payload).success) {
      setError('variance.reasonRequired');
      return;
    }
    try {
      await send.mutateAsync(payload);
    } catch (e) {
      setError(errorKey(e, APPROVE_ERRORS));
      return;
    }
    await qc.invalidateQueries({ queryKey: ['variance-approvals', taskId] });
    onClose();
  };

  return (
    <Modal
      closeButtonProps={{ 'aria-label': t('common.closeDialog') }}
      opened={item !== null}
      onClose={onClose}
      title={t('variance.approveTitle')}
      centered
    >
      {item && (
        <Stack>
          <Text dir="auto">{`${item.barcode} — ${item.name}`}</Text>
          <Text>
            {t('variance.approveImpact', { difference: item.difference, value: item.value })}
          </Text>
          <Select
            label={t('variance.reason')}
            placeholder={t('variance.pickReason')}
            data={(reasons.data ?? []).map((r) => ({ value: r.id, label: r.name }))}
            value={reasonId}
            onChange={setReasonId}
            nothingFoundMessage={t('variance.noReasons')}
            required
          />
          <Textarea
            label={t('variance.note')}
            value={note}
            onChange={(e) => setNote(e.currentTarget.value)}
            autosize
            minRows={2}
          />
          {error && (
            <Text c="red.7" role="alert">
              {t(error)}
            </Text>
          )}
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button onClick={() => void submit()} loading={send.isPending}>
              {t('variance.approve')}
            </Button>
          </Group>
        </Stack>
      )}
    </Modal>
  );
};

// لوحة الفروقات الكبيرة في صفحة النتائج: تظهر فقط حين يوجد حد وأصناف تتجاوزه.
// The large-variances panel on the results page: shown only when a threshold exists and items exceed it.
export const VarianceApprovalPanel = ({
  taskId,
  data,
  running,
}: {
  taskId: string;
  data: ApprovalsData;
  running: boolean;
}) => {
  const { t } = useTranslation();
  const canApprove = usePermission('inventory.task.approve_variance');
  const [picked, setPicked] = useState<ApprovalItem | null>(null);
  const open = data.items.filter((i) => !i.approved).length;
  if (data.items.length === 0) return null;

  return (
    <Card withBorder>
      <Stack>
        <Group justify="space-between">
          <Title order={2} size="h4">
            {t('variance.title')}
          </Title>
          <Badge color={open > 0 ? 'orange' : 'green'} variant="light">
            {t(open > 0 ? 'variance.open' : 'variance.allApproved', { count: open })}
          </Badge>
        </Group>
        {open > 0 && running && (
          <Alert color="orange">
            {t(canApprove ? 'variance.openHint' : 'variance.openHintNoPerm', {
              threshold: data.threshold,
            })}
          </Alert>
        )}
        <Table.ScrollContainer minWidth={560}>
          <Table>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>{t('items.barcode')}</Table.Th>
                <Table.Th>{t('items.name')}</Table.Th>
                <Table.Th>{t('results.difference')}</Table.Th>
                <Table.Th>{t('variance.value')}</Table.Th>
                <Table.Th>{t('variance.status')}</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {data.items.map((i) => (
                <Table.Tr key={i.itemId}>
                  <Table.Td dir="ltr">{i.barcode}</Table.Td>
                  <Table.Td dir="auto">{i.name}</Table.Td>
                  <Table.Td dir="ltr">{i.difference}</Table.Td>
                  <Table.Td dir="ltr">{i.value}</Table.Td>
                  <Table.Td>
                    {i.approved ? (
                      <Stack gap={2}>
                        <Badge color="green" variant="light">
                          {t('variance.approved')}
                        </Badge>
                        <Text size="xs" c="dimmed" dir="auto">
                          {`${i.reasonName ?? ''} — ${i.approvedBy ?? ''}`}
                        </Text>
                      </Stack>
                    ) : (
                      <Badge color="gray" variant="light">
                        {t('variance.pending')}
                      </Badge>
                    )}
                    {running && canApprove && (
                      <Button
                        mt={4}
                        size="compact-sm"
                        variant="default"
                        aria-label={`${t(i.approved ? 'variance.reapprove' : 'variance.approve')} ${i.barcode}`}
                        onClick={() => setPicked(i)}
                      >
                        {t(i.approved ? 'variance.reapprove' : 'variance.approve')}
                      </Button>
                    )}
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      </Stack>
      <ApproveModal item={picked} taskId={taskId} onClose={() => setPicked(null)} />
    </Card>
  );
};
