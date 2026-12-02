import {
  Alert,
  Badge,
  Button,
  Card,
  Group,
  Modal,
  Skeleton,
  Stack,
  Switch,
  Table,
  Text,
  TextInput,
  Title,
  VisuallyHidden,
} from '@mantine/core';
import { createVarianceReasonSchema, setVarianceThresholdSchema } from '@inventory/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import { errorKey } from '../../api/errors';
import { ConfirmDialog } from '../../components/ConfirmDialog';

interface Reason {
  id: string;
  name: string;
  active: boolean;
  version: number;
}
interface Settings {
  threshold: string | null;
  version: number;
}
const ERRORS = {
  REASON_NAME_TAKEN: 'variance.nameTaken',
  VERSION_CONFLICT: 'variance.versionConflict',
  NOT_FOUND: 'variance.reasonNotFound',
  FORBIDDEN: 'common.forbidden',
};

// الحد: مبلغ يتجاوزه |الفرق × السعر| فيلزم اعتماد مشرف؛ فارغ = معطَّل.
// The threshold: an amount that |difference × price| must exceed to need a supervisor's approval; empty = off.
const ThresholdCard = () => {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const settings = useQuery({
    queryKey: ['variance-settings'],
    queryFn: async () => (await api.get<Settings>('/variance/settings')).data,
  });
  useEffect(() => {
    if (settings.data)
      setText(settings.data.threshold ? String(Number(settings.data.threshold)) : '');
  }, [settings.data]);
  const save = useMutation({
    mutationFn: (threshold: string | null) => api.put('/variance/settings', { threshold }),
  });

  const submit = async () => {
    setError(null);
    setSaved(false);
    const threshold = text.trim() === '' ? null : text.trim();
    if (!setVarianceThresholdSchema.safeParse({ threshold }).success) {
      setError('variance.thresholdInvalid');
      return;
    }
    try {
      await save.mutateAsync(threshold);
    } catch (e) {
      setError(errorKey(e, ERRORS));
      return;
    }
    setSaved(true);
    await qc.invalidateQueries({ queryKey: ['variance-settings'] });
  };

  return (
    <Card withBorder>
      <Stack>
        <Title order={2} size="h4">
          {t('variance.thresholdTitle')}
        </Title>
        <Text c="dimmed" size="sm">
          {t('variance.thresholdHint')}
        </Text>
        {settings.isPending ? (
          <Skeleton height={60} />
        ) : (
          <Group align="flex-end">
            <TextInput
              label={t('variance.threshold')}
              description={t(
                settings.data?.threshold ? 'variance.thresholdOn' : 'variance.thresholdOff',
              )}
              value={text}
              onChange={(e) => {
                setText(e.currentTarget.value);
                setSaved(false);
              }}
              inputMode="decimal"
              dir="ltr"
              w={220}
            />
            <Button onClick={() => void submit()} loading={save.isPending}>
              {t('common.save')}
            </Button>
          </Group>
        )}
        {error && (
          <Text c="red.7" role="alert">
            {t(error)}
          </Text>
        )}
        {saved && <Alert color="green">{t('variance.saved')}</Alert>}
      </Stack>
    </Card>
  );
};

const ReasonModal = ({
  reason,
  creating,
  onClose,
}: {
  reason: Reason | null;
  creating: boolean;
  onClose: () => void;
}) => {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const opened = creating || reason !== null;
  useEffect(() => {
    if (opened) {
      setName(reason?.name ?? '');
      setError(null);
    }
  }, [opened, reason]);
  const send = useMutation({
    mutationFn: () =>
      reason
        ? api.patch(`/variance/reasons/${reason.id}`, {
            version: reason.version,
            name: name.trim(),
          })
        : api.post('/variance/reasons', { name: name.trim() }),
  });
  const submit = async () => {
    setError(null);
    if (!createVarianceReasonSchema.safeParse({ name }).success) {
      setError('variance.nameInvalid');
      return;
    }
    try {
      await send.mutateAsync();
    } catch (e) {
      setError(errorKey(e, ERRORS));
      return;
    }
    await qc.invalidateQueries({ queryKey: ['variance-reasons'] });
    onClose();
  };
  return (
    <Modal
      closeButtonProps={{ 'aria-label': t('common.closeDialog') }}
      opened={opened}
      onClose={onClose}
      title={t(reason ? 'variance.editReason' : 'variance.addReason')}
      centered
    >
      <Stack>
        <TextInput
          label={t('variance.reasonName')}
          value={name}
          onChange={(e) => setName(e.currentTarget.value)}
          maxLength={120}
          data-autofocus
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
            {t('common.save')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
};

// إعدادات اعتماد الفروقات: الحد وقائمة الأسباب (للمدير). Variance-approval settings: the threshold and the reasons list (manager).
export const VarianceSettingsPage = () => {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<Reason | null>(null);
  const [deleting, setDeleting] = useState<Reason | null>(null);
  const [rowError, setRowError] = useState<string | null>(null);
  const reasons = useQuery({
    queryKey: ['variance-reasons', 'all'],
    queryFn: async () => (await api.get<Reason[]>('/variance/reasons')).data,
  });
  const toggle = useMutation({
    mutationFn: (r: Reason) =>
      api.patch(`/variance/reasons/${r.id}`, { version: r.version, active: !r.active }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['variance-reasons'] }),
    onError: (e) => setRowError(errorKey(e, ERRORS)),
  });
  const remove = useMutation({
    mutationFn: (r: Reason) => api.del(`/variance/reasons/${r.id}`),
    onSuccess: async () => {
      setDeleting(null);
      await qc.invalidateQueries({ queryKey: ['variance-reasons'] });
    },
  });

  return (
    <Stack>
      <Title order={1} size="h2">
        {t('variance.settingsTitle')}
      </Title>
      <ThresholdCard />
      <Card withBorder>
        <Stack>
          <Group justify="space-between">
            <Title order={2} size="h4">
              {t('variance.reasonsTitle')}
            </Title>
            <Button onClick={() => setCreating(true)}>{t('variance.addReason')}</Button>
          </Group>
          {rowError && <Alert color="red">{t(rowError)}</Alert>}
          {reasons.isError && <Alert color="red">{t(errorKey(reasons.error))}</Alert>}
          {reasons.isPending && <Skeleton height={80} />}
          {reasons.data && reasons.data.length === 0 && (
            <Text c="dimmed">{t('variance.noReasonsYet')}</Text>
          )}
          {reasons.data && reasons.data.length > 0 && (
            <Table>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>{t('variance.reasonName')}</Table.Th>
                  <Table.Th>{t('entity.status')}</Table.Th>
                  <Table.Th>
                    <VisuallyHidden>{t('common.actions')}</VisuallyHidden>
                  </Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {reasons.data.map((r) => (
                  <Table.Tr key={r.id}>
                    <Table.Td dir="auto">{r.name}</Table.Td>
                    <Table.Td>
                      <Group gap="xs">
                        <Switch
                          aria-label={`${t('variance.active')}: ${r.name}`}
                          checked={r.active}
                          onChange={() => {
                            setRowError(null);
                            toggle.mutate(r);
                          }}
                        />
                        <Badge color={r.active ? 'green' : 'gray'} variant="light">
                          {t(r.active ? 'variance.active' : 'variance.inactive')}
                        </Badge>
                      </Group>
                    </Table.Td>
                    <Table.Td>
                      <Group gap="xs" justify="flex-end">
                        <Button
                          size="compact-sm"
                          variant="default"
                          aria-label={`${t('common.edit')} ${r.name}`}
                          onClick={() => setEditing(r)}
                        >
                          {t('common.edit')}
                        </Button>
                        <Button
                          size="compact-sm"
                          variant="light"
                          color="red"
                          aria-label={`${t('common.delete')} ${r.name}`}
                          onClick={() => setDeleting(r)}
                        >
                          {t('common.delete')}
                        </Button>
                      </Group>
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          )}
        </Stack>
      </Card>
      <ReasonModal
        reason={editing}
        creating={creating}
        onClose={() => {
          setCreating(false);
          setEditing(null);
        }}
      />
      <ConfirmDialog
        opened={deleting !== null}
        title={t('variance.deleteTitle')}
        message={t('variance.deleteMessage', { name: deleting?.name ?? '' })}
        confirmLabel={t('common.delete')}
        loading={remove.isPending}
        error={remove.isError ? t(errorKey(remove.error, ERRORS)) : null}
        onConfirm={() => deleting && remove.mutate(deleting)}
        onClose={() => {
          remove.reset();
          setDeleting(null);
        }}
      />
    </Stack>
  );
};
