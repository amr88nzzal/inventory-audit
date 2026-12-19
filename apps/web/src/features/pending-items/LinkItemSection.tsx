import { Alert, Button, Group, Select, Stack, Switch, Text, TextInput, Title } from '@mantine/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import { errorKey } from '../../api/errors';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import type { Item } from '../items/types';
import { PENDING_ERRORS } from './types';
import type { PendingItem } from './types';

const LINK_ERRORS = { ...PENDING_ERRORS, NOT_FOUND: 'pending.itemNotFound' };

// ربط المادة المجهولة بصنف قائم بدل إنشاء صنف: يصير باركودها بديلاً له وتُحتسب عدّاتها عليه.
// Link the unknown item to an existing item instead of creating one: its barcode becomes an alias and its counts apply to that item.
export const LinkItemSection = ({
  pending,
  onDone,
}: {
  pending: PendingItem;
  onDone: () => void;
}) => {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [term, setTerm] = useState('');
  const [debounced, setDebounced] = useState('');
  const [picked, setPicked] = useState<Item | null>(null);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // ربط كوحدة تعبئة باسم ومعامل بدل باركود بديل. Link as a pack unit (name + factor) instead of an alias.
  const [asPack, setAsPack] = useState(false);
  const [packName, setPackName] = useState(pending.unitName ?? '');
  const [packFactor, setPackFactor] = useState('');
  useEffect(() => {
    const id = setTimeout(() => setDebounced(term.trim()), 300);
    return () => clearTimeout(id);
  }, [term]);

  const found = useQuery({
    queryKey: ['items', 'link-search', debounced],
    queryFn: async () =>
      (
        await api.get<Item[]>(
          `/items?page=1&pageSize=10&sort=name&active=true&q=${encodeURIComponent(debounced)}`,
        )
      ).data,
    enabled: debounced.length >= 2,
  });
  const link = useMutation({
    mutationFn: (itemId: string) =>
      api.post(`/pending-items/${pending.id}/link`, {
        version: pending.version,
        itemId,
        ...(asPack ? { asPackUnit: { name: packName.trim(), factor: packFactor.trim() } } : {}),
      }),
  });
  const packValid = !asPack || (packName.trim().length > 0 && Number(packFactor) > 1);

  const options = [...(found.data ?? []), ...(picked ? [picked] : [])]
    .filter((v, i, a) => a.findIndex((x) => x.id === v.id) === i)
    .map((i) => ({ value: i.id, label: `${i.name} (${i.barcode})` }));

  const run = async (): Promise<void> => {
    if (!picked) return;
    setError(null);
    try {
      await link.mutateAsync(picked.id);
      await qc.invalidateQueries({ queryKey: ['pending-items'] });
      await qc.invalidateQueries({ queryKey: ['items'] });
      await qc.invalidateQueries({ queryKey: ['item', picked.id] });
      setAsking(false);
      onDone();
    } catch (e) {
      setError(errorKey(e, LINK_ERRORS));
    }
  };

  return (
    <Stack gap="xs">
      <Title order={3} size="h5">
        {t('pending.linkTitle')}
      </Title>
      <Text size="sm" c="dimmed">
        {t('pending.linkHint')}
      </Text>
      <Group align="flex-end" wrap="wrap">
        <Select
          label={t('pending.linkItem')}
          placeholder={t('pending.linkSearch')}
          searchable
          data={options}
          value={picked?.id ?? null}
          onSearchChange={setTerm}
          // البحث يجري في الخادم فلا نرشّح محلياً. Search runs on the server, so no local filtering.
          filter={({ options: all }) => all}
          nothingFoundMessage={
            debounced.length >= 2 ? t('pending.linkNone') : t('pending.linkType')
          }
          onChange={(v) => setPicked((found.data ?? []).find((i) => i.id === v) ?? picked)}
        />
        <Button variant="default" disabled={!picked || !packValid} onClick={() => setAsking(true)}>
          {t('pending.link')}
        </Button>
      </Group>
      <Switch
        label={t('pending.packUnit')}
        description={t('pending.packUnitHint')}
        checked={asPack}
        onChange={(e) => setAsPack(e.currentTarget.checked)}
      />
      {asPack && (
        <Group grow>
          <TextInput
            label={t('pending.packUnitName')}
            value={packName}
            onChange={(e) => setPackName(e.currentTarget.value)}
          />
          <TextInput
            label={t('pending.packFactor')}
            value={packFactor}
            inputMode="decimal"
            dir="ltr"
            onChange={(e) => setPackFactor(e.currentTarget.value)}
          />
        </Group>
      )}
      {error && !asking && (
        <Alert color="red" role="alert">
          {t(error)}
        </Alert>
      )}
      <ConfirmDialog
        opened={asking}
        title={t('pending.linkConfirmTitle')}
        message={t('pending.linkImpact', {
          barcode: pending.barcode,
          item: picked ? `${picked.name} (${picked.barcode})` : '',
        })}
        confirmLabel={t('pending.link')}
        loading={link.isPending}
        error={error ? t(error) : null}
        onConfirm={() => void run()}
        onClose={() => setAsking(false)}
      />
    </Stack>
  );
};
