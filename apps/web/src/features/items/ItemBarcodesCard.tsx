import { addItemBarcodeSchema } from '@inventory/shared';
import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Card,
  Group,
  Modal,
  Select,
  Stack,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import { errorKey } from '../../api/errors';
import { usePermission } from '../../auth/AuthProvider';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { ITEM_ERRORS } from './ItemFormModal';
import type { Item } from './types';
import type { UnitTemplate } from '../units/types';

const BARCODE_ERRORS = {
  ...ITEM_ERRORS,
  NOT_FOUND: 'items.aliasNotFound',
  UNIT_IN_USE: 'items.unitInUse',
};

type Unit = Item['units'][number];
type Editing =
  | { kind: 'primary' }
  | { kind: 'alias'; id: string; barcode: string }
  | { kind: 'unit'; unit: Unit }
  | null;

// باركودات الصنف كلها في بطاقة واحدة: الأساسي وبدائله للوحدة الأساسية (×1)،
// وباركود كل وحدة تعبئة بوحدته ومعامله بالنسبة للأساسية. من هنا يُسجَّل باركود
// الصندوق ويُعدَّل معامله، ومسحه يضيف المعامل تلقائياً.
// All of the item's barcodes in one card: primary and alternatives for the base unit
// (×1), and each pack unit's barcode with its unit and factor relative to the base.
// The box barcode is registered and its factor edited here; scanning it adds the factor.
export const ItemBarcodesCard = ({ item }: { item: Item }) => {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const canUpdate = usePermission('inventory.item.update');
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing>(null);
  const [removingAlias, setRemovingAlias] = useState<{ id: string; barcode: string } | null>(null);
  const [removingUnit, setRemovingUnit] = useState<Unit | null>(null);
  // الخادم القديم قد لا يرسل الحقول أثناء النشر. An older server may omit fields during a rollout.
  const aliases = item.barcodes ?? [];
  const units = item.units ?? [];

  const refresh = async (): Promise<void> => {
    await qc.invalidateQueries({ queryKey: ['item', item.id] });
    await qc.invalidateQueries({ queryKey: ['items'] });
    await qc.invalidateQueries({ queryKey: ['unit-templates'] });
  };
  const run = async (fn: () => Promise<unknown>): Promise<boolean> => {
    setError(null);
    try {
      await fn();
      await refresh();
      return true;
    } catch (e) {
      setError(errorKey(e, BARCODE_ERRORS));
      return false;
    }
  };
  const patchUnits = (next: Unit[]) =>
    api.patch(`/items/${item.id}`, {
      version: item.version,
      units: next.map((u) => ({ id: u.id, name: u.name, factor: u.factor, barcode: u.barcode })),
    });

  const row = (
    key: string,
    badge: string,
    color: string,
    barcode: string | null,
    unitLabel: string,
    actions: React.ReactNode,
  ) => (
    <Group key={key} justify="space-between" align="center" wrap="wrap">
      <Group gap="xs" wrap="wrap">
        <Badge variant="light" color={color}>
          {badge}
        </Badge>
        {barcode ? (
          <Text dir="ltr" fw={600} style={{ overflowWrap: 'anywhere' }}>
            {barcode}
          </Text>
        ) : (
          <Text c="dimmed">{t('items.barcodeNoBarcode')}</Text>
        )}
        <Text c="dimmed" size="sm">
          {unitLabel}
        </Text>
      </Group>
      {canUpdate && <Group gap={4}>{actions}</Group>}
    </Group>
  );
  const editBtn = (label: string, onClick: () => void) => (
    <Button size="compact-sm" variant="subtle" aria-label={label} onClick={onClick}>
      {t('common.edit')}
    </Button>
  );
  const deleteBtn = (label: string, onClick: () => void) => (
    <ActionIcon variant="subtle" color="red" aria-label={label} onClick={onClick}>
      ✕
    </ActionIcon>
  );

  return (
    <Card withBorder>
      <Stack>
        <Title order={2} size="h4">
          {t('items.barcodesTitle')}
        </Title>
        <Text size="sm" c="dimmed">
          {t('items.barcodesHint')}
        </Text>
        <Stack gap="sm">
          {row(
            'primary',
            t('items.barcodePrimary'),
            'teal',
            item.barcode,
            `${item.baseUnit} ×1`,
            editBtn(t('items.barcodeEdit', { barcode: item.barcode }), () =>
              setEditing({ kind: 'primary' }),
            ),
          )}
          {aliases.map((b) =>
            row(
              b.id,
              t('items.barcodeAlias'),
              'gray',
              b.barcode,
              `${item.baseUnit} ×1`,
              <>
                {editBtn(t('items.barcodeEdit', { barcode: b.barcode }), () =>
                  setEditing({ kind: 'alias', id: b.id, barcode: b.barcode }),
                )}
                {deleteBtn(t('items.aliasRemove', { barcode: b.barcode }), () =>
                  setRemovingAlias(b),
                )}
              </>,
            ),
          )}
          {aliases.length === 0 && <Text c="dimmed">{t('items.noAliases')}</Text>}
          {units.map((u) =>
            row(
              u.id,
              t('items.barcodePack'),
              'yellow',
              u.barcode,
              `${u.name} ${t('items.barcodeEquals', { factor: u.factor, base: item.baseUnit })}`,
              <>
                {editBtn(t('items.barcodeEdit', { barcode: u.barcode ?? u.name }), () =>
                  setEditing({ kind: 'unit', unit: u }),
                )}
                {deleteBtn(t('items.unitRemove', { name: u.name }), () => setRemovingUnit(u))}
              </>,
            ),
          )}
        </Stack>

        {canUpdate && <AddBarcodeForm item={item} run={run} setError={setError} />}
        {error && (
          <Alert color="red" role="alert">
            {t(error)}
          </Alert>
        )}
      </Stack>

      {editing && (
        <EditBarcodeModal
          item={item}
          editing={editing}
          onClose={() => setEditing(null)}
          onSave={async (values) => {
            const ok = await run(async () => {
              if (editing.kind === 'primary') {
                await api.patch(`/items/${item.id}`, {
                  version: item.version,
                  barcode: values.barcode,
                });
              } else if (editing.kind === 'alias') {
                // إضافة الجديد أولاً: إن تصادم بقي القديم. Add the new first: on collision the old stays.
                await api.post(`/items/${item.id}/barcodes`, { barcode: values.barcode });
                await api.del(`/items/${item.id}/barcodes/${editing.id}`);
              } else {
                await patchUnits(
                  units.map((u) =>
                    u.id === editing.unit.id
                      ? {
                          ...u,
                          name: values.name,
                          factor: values.factor,
                          barcode: values.barcode === '' ? null : values.barcode,
                        }
                      : u,
                  ),
                );
              }
            });
            if (ok) setEditing(null);
          }}
        />
      )}
      <ConfirmDialog
        opened={removingAlias !== null}
        title={t('items.aliasRemoveTitle')}
        message={t('items.aliasRemoveImpact', { barcode: removingAlias?.barcode ?? '' })}
        confirmLabel={t('common.delete')}
        onConfirm={() => {
          if (removingAlias)
            void run(() => api.del(`/items/${item.id}/barcodes/${removingAlias.id}`)).then(() =>
              setRemovingAlias(null),
            );
        }}
        onClose={() => setRemovingAlias(null)}
      />
      <ConfirmDialog
        opened={removingUnit !== null}
        title={t('items.unitRemoveTitle')}
        message={t('items.unitRemoveImpact', { name: removingUnit?.name ?? '' })}
        confirmLabel={t('common.delete')}
        onConfirm={() => {
          if (removingUnit)
            void run(() => patchUnits(units.filter((u) => u.id !== removingUnit.id))).then((ok) => {
              if (ok) setRemovingUnit(null);
            });
        }}
        onClose={() => setRemovingUnit(null)}
      />
    </Card>
  );
};

const EditBarcodeModal = ({
  item,
  editing,
  onClose,
  onSave,
}: {
  item: Item;
  editing: NonNullable<Editing>;
  onClose: () => void;
  onSave: (values: { barcode: string; name: string; factor: string }) => Promise<void>;
}) => {
  const { t } = useTranslation();
  const [barcode, setBarcode] = useState(
    editing.kind === 'primary'
      ? item.barcode
      : editing.kind === 'alias'
        ? editing.barcode
        : (editing.unit.barcode ?? ''),
  );
  const [name, setName] = useState(editing.kind === 'unit' ? editing.unit.name : '');
  const [factor, setFactor] = useState(editing.kind === 'unit' ? editing.unit.factor : '');
  const [saving, setSaving] = useState(false);
  return (
    <Modal
      opened
      onClose={onClose}
      title={t(editing.kind === 'unit' ? 'items.unitEditTitle' : 'items.barcodeEditTitle')}
      centered
      closeButtonProps={{ 'aria-label': t('common.closeDialog') }}
    >
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          setSaving(true);
          void onSave({
            barcode: barcode.trim(),
            name: name.trim(),
            factor: factor.trim(),
          }).finally(() => setSaving(false));
        }}
      >
        <Stack>
          {editing.kind === 'unit' && (
            <Group grow align="flex-start">
              <TextInput
                label={t('items.unitNameLabel')}
                required
                value={name}
                onChange={(e) => setName(e.currentTarget.value)}
              />
              <TextInput
                label={t('items.unitFactorLabel')}
                required
                inputMode="decimal"
                value={factor}
                onChange={(e) => setFactor(e.currentTarget.value)}
              />
            </Group>
          )}
          <TextInput
            label={t(editing.kind === 'unit' ? 'items.unitBarcodeLabel' : 'items.barcodeNewValue')}
            required={editing.kind !== 'unit'}
            dir="ltr"
            value={barcode}
            onChange={(e) => setBarcode(e.currentTarget.value)}
          />
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" loading={saving}>
              {t('common.save')}
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
};

const AddBarcodeForm = ({
  item,
  run,
  setError,
}: {
  item: Item;
  run: (fn: () => Promise<unknown>) => Promise<boolean>;
  setError: (e: string | null) => void;
}) => {
  const { t } = useTranslation();
  const [kind, setKind] = useState<'alias' | 'pack' | 'template'>('alias');
  const [barcode, setBarcode] = useState('');
  const [name, setName] = useState('');
  const [factor, setFactor] = useState('');
  const [templateId, setTemplateId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const templates = useQuery({
    queryKey: ['unit-templates'],
    queryFn: async () => (await api.get<UnitTemplate[]>('/unit-templates')).data,
    enabled: kind === 'template',
  });
  const add = useMutation({
    mutationFn: (body: { barcode: string }) => api.post(`/items/${item.id}/barcodes`, body),
  });

  const submit = async (): Promise<void> => {
    setError(null);
    const code = barcode.trim();
    if (kind === 'alias' && !addItemBarcodeSchema.safeParse({ barcode: code }).success)
      return setError('items.aliasInvalid');
    setSaving(true);
    const ok = await run(async () => {
      if (kind === 'alias') {
        await add.mutateAsync({ barcode: code });
      } else if (kind === 'template') {
        if (!templateId) throw new Error('template');
        await api.post(`/unit-templates/${templateId}/apply`, {
          itemId: item.id,
          ...(factor.trim() !== '' ? { factor: factor.trim() } : {}),
          ...(code !== '' ? { barcode: code } : {}),
        });
      } else {
        await api.patch(`/items/${item.id}`, {
          version: item.version,
          units: [
            ...(item.units ?? []).map((u) => ({
              id: u.id,
              name: u.name,
              factor: u.factor,
              barcode: u.barcode,
            })),
            { name: name.trim(), factor: factor.trim(), ...(code !== '' ? { barcode: code } : {}) },
          ],
        });
      }
    });
    setSaving(false);
    if (ok) {
      setBarcode('');
      setName('');
      setFactor('');
    }
  };

  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <Stack gap="xs">
        <Title order={3} size="h5">
          {t('items.barcodeAddTitle')}
        </Title>
        <Group grow align="flex-end">
          <TextInput
            label={t('items.aliasNew')}
            dir="ltr"
            value={barcode}
            onChange={(e) => setBarcode(e.currentTarget.value)}
          />
          <Select
            label={t('items.barcodeKind')}
            data={[
              { value: 'alias', label: t('items.barcodeKindAlias') },
              { value: 'pack', label: t('items.barcodeKindPack') },
              { value: 'template', label: t('items.barcodeKindTemplate') },
            ]}
            value={kind}
            onChange={(v) => setKind((v as typeof kind) ?? 'alias')}
            allowDeselect={false}
          />
        </Group>
        {kind === 'pack' && (
          <Group grow align="flex-start">
            <TextInput
              label={t('items.unitNameLabel')}
              placeholder={t('items.unitNamePh')}
              required
              value={name}
              onChange={(e) => setName(e.currentTarget.value)}
            />
            <TextInput
              label={t('items.unitFactorLabel')}
              placeholder={t('items.unitFactorPh')}
              required
              inputMode="decimal"
              value={factor}
              onChange={(e) => setFactor(e.currentTarget.value)}
            />
          </Group>
        )}
        {kind === 'template' && (
          <Group grow align="flex-start">
            <Select
              label={t('items.barcodeTemplate')}
              placeholder={t('items.barcodeTemplatePh')}
              required
              data={(templates.data ?? []).map((u) => ({
                value: u.id,
                label: `${u.name} ×${u.defaultFactor}`,
              }))}
              value={templateId}
              onChange={(v) => {
                setTemplateId(v);
                const tpl = (templates.data ?? []).find((u) => u.id === v);
                if (tpl) setFactor(tpl.defaultFactor);
              }}
            />
            <TextInput
              label={t('items.unitFactorLabel')}
              inputMode="decimal"
              value={factor}
              onChange={(e) => setFactor(e.currentTarget.value)}
            />
          </Group>
        )}
        <Button type="submit" loading={saving} w="fit-content">
          {t('items.aliasAdd')}
        </Button>
      </Stack>
    </form>
  );
};
