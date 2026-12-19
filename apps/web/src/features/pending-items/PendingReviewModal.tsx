import { approvePendingItemSchema, rejectPendingItemSchema } from '@inventory/shared';
import {
  Alert,
  Badge,
  Button,
  Group,
  Modal,
  SimpleGrid,
  Stack,
  Text,
  TextInput,
  Textarea,
} from '@mantine/core';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import { errorKey } from '../../api/errors';
import { usePermission } from '../../auth/AuthProvider';
import { AuthImage } from '../../components/AuthImage';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { LinkItemSection } from './LinkItemSection';
import { PENDING_ERRORS } from './types';
import type { PendingItem } from './types';

// مراجعة مادة واحدة: الصور والبيانات، ثم اعتماد (ينشئ الصنف) أو رفض بسبب. بعد القرار لا تعديل.
// Review one registration: photos and data, then approve (creates the item) or reject with a reason. Final once decided.
export const PendingReviewModal = ({
  item,
  onClose,
}: {
  item: PendingItem;
  onClose: () => void;
}) => {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const canReview = usePermission('inventory.pending_item.review');
  const canCreateItem = usePermission('inventory.item.create');
  const canLink = usePermission('inventory.item.update');
  const decided = item.status !== 'pending';
  const [form, setForm] = useState({
    name: item.name,
    price: item.price ?? '',
    // افتراضياً من سياق المعلّق، والمراجع يصحّح. Defaults from the pending context; the reviewer corrects.
    category: item.category ?? '',
    supplier: item.supplier ?? '',
    accountNo: item.accountNo ?? '',
    baseUnit: item.unitName ?? '',
  });
  const [reason, setReason] = useState('');
  const [mode, setMode] = useState<'approve' | 'reject' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const decide = useMutation({
    mutationFn: (v: { path: 'approve' | 'reject'; body: object }) =>
      api.post(`/pending-items/${item.id}/${v.path}`, v.body),
  });
  const run = async (path: 'approve' | 'reject', body: object): Promise<void> => {
    setError(null);
    try {
      await decide.mutateAsync({ path, body });
      await qc.invalidateQueries({ queryKey: ['pending-items'] });
      // الصنف الجديد يظهر في الأصناف، ونتائج المهام تتغير. The new item shows in items and task results change.
      if (path === 'approve') await qc.invalidateQueries({ queryKey: ['items'] });
      setMode(null);
      onClose();
    } catch (e) {
      setError(errorKey(e, PENDING_ERRORS));
    }
  };

  const approvePayload = () => ({
    version: item.version,
    name: form.name.trim(),
    // السعر الفارغ يعني بلا سعر. An empty price means no price.
    price: form.price.trim() === '' ? null : form.price.trim(),
    ...(form.category.trim() ? { category: form.category.trim() } : {}),
    ...(form.supplier.trim() ? { supplier: form.supplier.trim() } : {}),
    ...(form.accountNo.trim() ? { accountNo: form.accountNo.trim() } : {}),
    ...(form.baseUnit.trim() ? { baseUnit: form.baseUnit.trim() } : {}),
  });
  const askApprove = (): void => {
    if (!approvePendingItemSchema.safeParse(approvePayload()).success)
      return setError('pending.invalid');
    setError(null);
    setMode('approve');
  };
  const askReject = (): void => {
    if (
      !rejectPendingItemSchema.safeParse({ version: item.version, reason: reason.trim() }).success
    )
      return setError('pending.reasonRequired');
    setError(null);
    setMode('reject');
  };

  return (
    <>
      <Modal
        closeButtonProps={{ 'aria-label': t('common.closeDialog') }}
        opened
        onClose={onClose}
        size="lg"
        title={`${t('pending.review')} — ${item.barcode}`}
      >
        <Stack>
          <Group gap="xs">
            <Badge
              color={
                item.status === 'approved' ? 'green' : item.status === 'rejected' ? 'red' : 'gray'
              }
            >
              {t(`pending.status.${item.status}`)}
            </Badge>
            <Text size="sm" c="dimmed">
              {t('pending.registeredBy', { name: item.createdByName })}
            </Text>
          </Group>
          {item.note && <Text>{item.note}</Text>}
          {(item.taskNo !== null ||
            item.locationCode ||
            item.quantity ||
            item.supplier ||
            item.category ||
            item.accountNo) && (
            <Stack gap={2}>
              <Text fw={600}>{t('pending.context')}</Text>
              {item.taskNo !== null && (
                <Text size="sm">
                  {t('pending.task')}: {`#${item.taskNo} ${item.taskTitle ?? ''}`.trim()}
                </Text>
              )}
              {item.locationCode && (
                <Text size="sm">
                  {t('pending.location')}:{' '}
                  {`${item.locationCode}${item.locationName ? ` · ${item.locationName}` : ''}`}
                </Text>
              )}
              {item.quantity && (
                <Text size="sm">
                  {t('pending.quantity')}: {item.quantity}
                  {item.unitName ? ` ${item.unitName}` : ''}
                </Text>
              )}
              {item.supplier && (
                <Text size="sm">
                  {t('pending.supplier')}: {item.supplier}
                </Text>
              )}
              {item.category && (
                <Text size="sm">
                  {t('pending.category')}: {item.category}
                </Text>
              )}
              {item.accountNo && (
                <Text size="sm">
                  {t('pending.accountNo')}: {item.accountNo}
                </Text>
              )}
            </Stack>
          )}
          <SimpleGrid cols={{ base: 1, sm: 2 }}>
            <Stack gap={4}>
              <Text fw={600}>{t('pending.productPhoto')}</Text>
              {item.productPhotoId ? (
                <AuthImage fileId={item.productPhotoId} alt={t('pending.productPhoto')} />
              ) : (
                <Text c="dimmed">{t('pending.noPhoto')}</Text>
              )}
            </Stack>
            <Stack gap={4}>
              <Text fw={600}>{t('pending.barcodePhoto')}</Text>
              {item.barcodePhotoId ? (
                <AuthImage fileId={item.barcodePhotoId} alt={t('pending.barcodePhoto')} />
              ) : (
                <Text c="dimmed">{t('pending.noPhoto')}</Text>
              )}
            </Stack>
          </SimpleGrid>

          {decided ? (
            <Stack gap={4}>
              {item.reviewNote && (
                <Text>{t('pending.rejectReason', { reason: item.reviewNote })}</Text>
              )}
              <Text c="dimmed">{t('pending.final')}</Text>
            </Stack>
          ) : canReview ? (
            <Stack>
              <TextInput
                label={t('pending.name')}
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.currentTarget.value })}
              />
              <TextInput
                label={t('pending.price')}
                value={form.price}
                inputMode="decimal"
                dir="ltr"
                onChange={(e) => setForm({ ...form, price: e.currentTarget.value })}
              />
              <Group grow>
                <TextInput
                  label={t('pending.category')}
                  value={form.category}
                  onChange={(e) => setForm({ ...form, category: e.currentTarget.value })}
                />
                <TextInput
                  label={t('pending.supplier')}
                  value={form.supplier}
                  onChange={(e) => setForm({ ...form, supplier: e.currentTarget.value })}
                />
              </Group>
              <Group grow>
                <TextInput
                  label={t('pending.accountNo')}
                  value={form.accountNo}
                  onChange={(e) => setForm({ ...form, accountNo: e.currentTarget.value })}
                />
                <TextInput
                  label={t('pending.baseUnit')}
                  value={form.baseUnit}
                  onChange={(e) => setForm({ ...form, baseUnit: e.currentTarget.value })}
                />
              </Group>
              <Textarea
                label={t('pending.reason')}
                description={t('pending.reasonHint')}
                value={reason}
                onChange={(e) => setReason(e.currentTarget.value)}
                autosize
                minRows={2}
              />
              {!canCreateItem && <Text c="dimmed">{t('pending.needItemCreate')}</Text>}
              {error && (
                <Alert color="red" role="alert">
                  {t(error)}
                </Alert>
              )}
              <Group justify="flex-end">
                <Button variant="default" color="red" onClick={askReject}>
                  {t('pending.reject')}
                </Button>
                <Button onClick={askApprove} disabled={!canCreateItem}>
                  {t('pending.approve')}
                </Button>
              </Group>
              {canLink && <LinkItemSection pending={item} onDone={onClose} />}
            </Stack>
          ) : (
            <Text c="dimmed">{t('pending.readOnly')}</Text>
          )}
        </Stack>
      </Modal>

      <ConfirmDialog
        opened={mode === 'approve'}
        title={t('pending.approveTitle')}
        message={t('pending.approveImpact', { barcode: item.barcode })}
        confirmLabel={t('pending.approve')}
        loading={decide.isPending}
        error={error ? t(error) : null}
        onConfirm={() => void run('approve', approvePayload())}
        onClose={() => setMode(null)}
      />
      <ConfirmDialog
        opened={mode === 'reject'}
        title={t('pending.rejectTitle')}
        message={t('pending.rejectImpact', { barcode: item.barcode })}
        confirmLabel={t('pending.reject')}
        loading={decide.isPending}
        error={error ? t(error) : null}
        onConfirm={() => void run('reject', { version: item.version, reason: reason.trim() })}
        onClose={() => setMode(null)}
      />
    </>
  );
};
