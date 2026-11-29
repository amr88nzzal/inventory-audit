import { Alert, Button, Group, Modal, Stack, Text, TextInput } from '@mantine/core';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

// كلمة المرور المؤقتة تظهر هنا مرة واحدة فقط؛ لا تُخزَّن في أي مكان ويُمسح الاحتفاظ بها عند الإغلاق.
// The temporary password is shown here once only; it is stored nowhere and dropped on close.
export const TemporaryPasswordModal = ({
  username,
  password,
  onClose,
}: {
  username: string;
  password: string | null;
  onClose: () => void;
}) => {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(password ?? '');
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return (
    <Modal
      closeButtonProps={{ 'aria-label': t('common.closeDialog') }}
      opened={password !== null}
      onClose={onClose}
      closeOnClickOutside={false}
      closeOnEscape={false}
      title={t('users.tempTitle')}
      centered
    >
      <Stack>
        <Alert color="orange">{t('users.tempWarning')}</Alert>
        <Text>{t('users.tempFor', { username })}</Text>
        <TextInput
          label={t('users.tempPassword')}
          value={password ?? ''}
          readOnly
          styles={{ input: { direction: 'ltr', textAlign: 'start' } }}
        />
        <Group justify="space-between">
          <Button variant="default" onClick={() => void copy()}>
            {copied ? t('users.copied') : t('users.copy')}
          </Button>
          <Button
            onClick={() => {
              setCopied(false);
              onClose();
            }}
          >
            {t('users.tempDone')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
};
