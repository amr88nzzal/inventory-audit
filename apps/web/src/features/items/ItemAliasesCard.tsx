import { addItemBarcodeSchema } from '@inventory/shared';
import {
  ActionIcon,
  Alert,
  Button,
  Card,
  Group,
  Stack,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import { errorKey } from '../../api/errors';
import { usePermission } from '../../auth/AuthProvider';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { ITEM_ERRORS } from './ItemFormModal';
import type { Item } from './types';

const ALIAS_ERRORS = { ...ITEM_ERRORS, NOT_FOUND: 'items.aliasNotFound' };

// الباركودات البديلة: يحمل الصنف أكثر من باركود (عبوة قديمة، مورد آخر). مسحها يُحتسب على الصنف نفسه.
// Alternative barcodes: one item carries several barcodes (old packaging, another supplier); scanning any counts on the same item.
export const ItemAliasesCard = ({ item }: { item: Item }) => {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const canUpdate = usePermission('inventory.item.update');
  const [barcode, setBarcode] = useState('');
  const [error, setError] = useState<string | null>(null);
  // الخادم القديم قد لا يرسل الحقل أثناء النشر. An older server may omit the field during a rollout.
  const aliases = item.barcodes ?? [];
  const [removing, setRemoving] = useState<{ id: string; barcode: string } | null>(null);

  const refresh = async (): Promise<void> => {
    await qc.invalidateQueries({ queryKey: ['item', item.id] });
    await qc.invalidateQueries({ queryKey: ['items'] });
  };
  const add = useMutation({
    mutationFn: (body: { barcode: string }) => api.post(`/items/${item.id}/barcodes`, body),
  });
  const remove = useMutation({
    mutationFn: (barcodeId: string) => api.del(`/items/${item.id}/barcodes/${barcodeId}`),
  });

  const submit = async (): Promise<void> => {
    setError(null);
    const body = { barcode: barcode.trim() };
    if (!addItemBarcodeSchema.safeParse(body).success) return setError('items.aliasInvalid');
    try {
      await add.mutateAsync(body);
      setBarcode('');
      await refresh();
    } catch (e) {
      setError(errorKey(e, ALIAS_ERRORS));
    }
  };
  const doRemove = async (): Promise<void> => {
    if (!removing) return;
    try {
      await remove.mutateAsync(removing.id);
      await refresh();
    } catch (e) {
      setError(errorKey(e, ALIAS_ERRORS));
    }
    setRemoving(null);
  };

  return (
    <Card withBorder>
      <Stack>
        <Title order={2} size="h4">
          {t('items.aliasesTitle')}
        </Title>
        <Text size="sm" c="dimmed">
          {t('items.aliasesHint')}
        </Text>
        {aliases.length === 0 ? (
          <Text c="dimmed">{t('items.noAliases')}</Text>
        ) : (
          <Stack gap={4} component="ul" p={0} m={0} style={{ listStyle: 'none' }}>
            {aliases.map((b) => (
              <Group key={b.id} component="li" justify="space-between">
                <Text dir="ltr">{b.barcode}</Text>
                {canUpdate && (
                  <ActionIcon
                    variant="subtle"
                    color="red"
                    aria-label={t('items.aliasRemove', { barcode: b.barcode })}
                    onClick={() => setRemoving(b)}
                  >
                    ✕
                  </ActionIcon>
                )}
              </Group>
            ))}
          </Stack>
        )}
        {canUpdate && (
          <form
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <Group align="flex-end">
              <TextInput
                label={t('items.aliasNew')}
                value={barcode}
                dir="ltr"
                onChange={(e) => setBarcode(e.currentTarget.value)}
              />
              <Button type="submit" loading={add.isPending}>
                {t('items.aliasAdd')}
              </Button>
            </Group>
          </form>
        )}
        {error && (
          <Alert color="red" role="alert">
            {t(error)}
          </Alert>
        )}
      </Stack>
      <ConfirmDialog
        opened={removing !== null}
        title={t('items.aliasRemoveTitle')}
        message={t('items.aliasRemoveImpact', { barcode: removing?.barcode ?? '' })}
        confirmLabel={t('common.delete')}
        loading={remove.isPending}
        onConfirm={() => void doRemove()}
        onClose={() => setRemoving(null)}
      />
    </Card>
  );
};
