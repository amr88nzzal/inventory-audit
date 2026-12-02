import { Button, Group, Modal, Stack, Text, TextInput } from '@mantine/core';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

// تأكيد الحذف الجماعي؛ "حذف الكل" يطلب كتابة العدد. Bulk-delete confirmation; "delete all" asks to type the count.
export const BulkDeleteModal = ({
  opened,
  all,
  count,
  loading,
  error,
  onConfirm,
  onClose,
}: {
  opened: boolean;
  all: boolean;
  count: number;
  loading: boolean;
  error: string | null;
  onConfirm: () => void;
  onClose: () => void;
}) => {
  const { t } = useTranslation();
  const [typed, setTyped] = useState('');
  useEffect(() => {
    if (!opened) setTyped('');
  }, [opened]);
  const ready = !all || typed.trim() === String(count);
  return (
    <Modal
      closeButtonProps={{ 'aria-label': t('common.closeDialog') }}
      opened={opened}
      onClose={onClose}
      title={t(all ? 'items.bulkDeleteAllTitle' : 'items.bulkDeleteTitle')}
      centered
    >
      <Stack>
        <Text>
          {t(all ? 'items.bulkDeleteAllMessage' : 'items.bulkDeleteSelectedMessage', { count })}
        </Text>
        {all && (
          <TextInput
            label={t('items.bulkDeleteAllType', { count })}
            value={typed}
            onChange={(e) => setTyped(e.currentTarget.value)}
          />
        )}
        {error && (
          <Text c="red.7" role="alert">
            {error}
          </Text>
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button color="red" disabled={!ready} loading={loading} onClick={onConfirm}>
            {t('common.delete')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
};
