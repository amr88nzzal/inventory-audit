import { createItemSchema, updateItemSchema } from '@inventory/shared';
import {
  Button,
  Card,
  Group,
  Modal,
  ScrollArea,
  Select,
  Stack,
  Switch,
  Text,
  TextInput,
} from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api/client';
import type { UnitTemplate } from '../units/types';
import { useEffect, useState } from 'react';
import { useFieldArray, useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { errorKey } from '../../api/errors';
import type { Item } from './types';

interface FormValues {
  barcode: string;
  sku: string;
  name: string;
  price: string;
  supplier: string;
  category: string;
  accountNo: string;
  baseUnit: string;
  tolerancePct: string;
  active: boolean;
  units: { id?: string; name: string; factor: string; barcode: string }[];
}
export type ItemPayload = Record<string, unknown>;

const OPTIONAL = ['sku', 'price', 'supplier', 'category', 'accountNo', 'tolerancePct'] as const;
export const ITEM_ERRORS = {
  BARCODE_TAKEN: 'items.barcodeTaken',
  SKU_TAKEN: 'items.skuTaken',
  VERSION_CONFLICT: 'items.versionConflict',
  VALIDATION_ERROR: 'items.unitsInvalid',
  FORBIDDEN: 'common.forbidden',
};

const empty: FormValues = {
  barcode: '',
  sku: '',
  name: '',
  price: '',
  supplier: '',
  category: '',
  accountNo: '',
  baseUnit: '',
  tolerancePct: '',
  active: true,
  units: [],
};
const fromItem = (i: Item): FormValues => ({
  barcode: i.barcode,
  sku: i.sku ?? '',
  name: i.name,
  price: i.price ?? '',
  supplier: i.supplier ?? '',
  category: i.category ?? '',
  accountNo: i.accountNo ?? '',
  baseUnit: i.baseUnit,
  tolerancePct: i.tolerancePct ?? '',
  active: i.active,
  units: i.units.map((u) => ({
    id: u.id,
    name: u.name,
    factor: u.factor,
    barcode: u.barcode ?? '',
  })),
});

// نبني الحمولة ثم نمرّرها على مخطط الخادم نفسه (shared) فلا تتباعد القواعد.
// Build the payload, then run it through the server's own schema (shared) so the rules never drift.
const payloadOf = (v: FormValues, mode: 'create' | 'edit', version: number): ItemPayload => {
  const base: ItemPayload = {
    barcode: v.barcode,
    name: v.name,
    // الفارغ يمسح باركود الوحدة عند التعديل ويعني «بلا باركود» عند الإنشاء.
    // Blank clears the unit barcode on edit and means "no barcode" on create.
    units: v.units.map((u) => ({
      ...(u.id ? { id: u.id } : {}),
      name: u.name,
      factor: u.factor,
      ...(u.barcode.trim() !== ''
        ? { barcode: u.barcode.trim() }
        : mode === 'edit'
          ? { barcode: null }
          : {}),
    })),
  };
  // الفارغ يترك الافتراضي في الخادم عند الإنشاء. Empty leaves the server default on create.
  if (v.baseUnit.trim() !== '') base['baseUnit'] = v.baseUnit;
  for (const k of OPTIONAL) {
    const val = v[k].trim();
    if (mode === 'edit') base[k] = val === '' ? null : val;
    else if (val !== '') base[k] = val;
  }
  if (mode === 'edit') {
    base['version'] = version;
    base['active'] = v.active;
  }
  return base;
};

export const ItemFormModal = ({
  opened,
  mode,
  item,
  onSubmit,
  onClose,
}: {
  opened: boolean;
  mode: 'create' | 'edit';
  item?: Item;
  onSubmit: (payload: ItemPayload) => Promise<void>;
  onClose: () => void;
}) => {
  const { t } = useTranslation();
  const [error, setError] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    reset,
    control,
    watch,
    setValue,
    setError: setFieldError,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({ defaultValues: empty });
  const units = useFieldArray({ control, name: 'units' });
  const templateQuery = useQuery({
    queryKey: ['unit-templates'],
    queryFn: async () => (await api.get<UnitTemplate[]>('/unit-templates')).data,
    enabled: opened,
  });
  const templates = templateQuery.data ?? [];
  useEffect(() => {
    if (opened) {
      reset(item ? fromItem(item) : empty);
      setError(null);
    }
  }, [opened, item, reset]);

  const submit = handleSubmit(async (v) => {
    setError(null);
    const payload = payloadOf(v, mode, item?.version ?? 1);
    const parsed = (mode === 'create' ? createItemSchema : updateItemSchema).safeParse(payload);
    if (!parsed.success) {
      let general = false;
      for (const issue of parsed.error.issues) {
        const [head, idx, leaf] = issue.path;
        if (head === 'units' && typeof idx === 'number' && typeof leaf === 'string')
          setFieldError(`units.${idx}.${leaf}` as 'units.0.name', { message: 'invalid' });
        else if (typeof head === 'string' && head in empty && head !== 'units')
          setFieldError(head as keyof FormValues, { message: 'invalid' });
        else general = true;
      }
      if (general) setError('items.unitsInvalid');
      return;
    }
    try {
      await onSubmit(payload);
    } catch (e) {
      setError(errorKey(e, ITEM_ERRORS));
    }
  });

  const text = (
    name: keyof Omit<FormValues, 'units' | 'active'>,
    label: string,
    required = false,
  ) => (
    <TextInput
      label={label}
      required={required}
      {...register(name)}
      error={errors[name] ? t('items.fieldInvalid') : undefined}
    />
  );

  return (
    <Modal
      closeButtonProps={{ 'aria-label': t('common.closeDialog') }}
      opened={opened}
      onClose={onClose}
      title={t(mode === 'create' ? 'items.add' : 'items.edit')}
      centered
      size="lg"
      scrollAreaComponent={ScrollArea.Autosize}
    >
      <form onSubmit={submit} noValidate>
        <Stack>
          {text('barcode', t('items.barcode'), true)}
          {text('name', t('items.name'), true)}
          <Group grow align="flex-start">
            {text('sku', t('items.sku'))}
            {text('category', t('items.category'))}
          </Group>
          <Group grow align="flex-start">
            {text('supplier', t('items.supplier'))}
            {text('accountNo', t('items.accountNo'))}
          </Group>
          <Group grow align="flex-start">
            {text('price', t('items.price'))}
            {text('tolerancePct', t('items.tolerancePct'))}
          </Group>
          {text('baseUnit', t('items.baseUnit'), mode === 'edit')}

          <Stack gap="xs">
            <Text fw={600}>{t('items.units')}</Text>
            <Text size="sm" c="dimmed">
              {t('items.unitsHint')}
            </Text>
            {units.fields.map((f, i) => (
              // صف الوحدة مكدّس: الاسم والمعامل في سطر، وباركود التعبئة بعرض كامل تحته
              // فلا يُقصّ على الهاتف كما حدث. The unit row stacks: name and factor on one
              // line, the pack barcode full-width below so it never clips on a phone.
              <Card key={f.id} withBorder padding="sm">
                <Stack gap="xs">
                  <Group grow align="flex-start">
                    <TextInput
                      label={t('items.unitNameLabel')}
                      aria-label={t('items.unitName', { n: i + 1 })}
                      placeholder={t('items.unitNamePh')}
                      {...register(`units.${i}.name`)}
                      error={errors.units?.[i]?.name ? t('items.fieldInvalid') : undefined}
                    />
                    <TextInput
                      label={t('items.unitFactorLabel')}
                      aria-label={t('items.unitFactor', { n: i + 1 })}
                      placeholder={t('items.unitFactorPh')}
                      inputMode="decimal"
                      {...register(`units.${i}.factor`)}
                      error={errors.units?.[i]?.factor ? t('items.factorInvalid') : undefined}
                    />
                  </Group>
                  <Group align="flex-end" wrap="nowrap">
                    <TextInput
                      label={t('items.unitBarcodeLabel')}
                      aria-label={t('items.unitBarcode', { n: i + 1 })}
                      placeholder={t('items.unitBarcodePh')}
                      dir="ltr"
                      style={{ flex: 1, minWidth: 0 }}
                      {...register(`units.${i}.barcode`)}
                      error={errors.units?.[i]?.barcode ? t('items.fieldInvalid') : undefined}
                    />
                    <Button
                      variant="light"
                      color="red"
                      onClick={() => units.remove(i)}
                      aria-label={t('items.removeUnit', { n: i + 1 })}
                    >
                      {t('common.delete')}
                    </Button>
                  </Group>
                </Stack>
              </Card>
            ))}
            <Group align="flex-end">
              <Button
                variant="default"
                onClick={() => units.append({ name: '', factor: '', barcode: '' })}
                disabled={units.fields.length >= 10}
              >
                {t('items.addUnit')}
              </Button>
              {templates.length > 0 && (
                <Select
                  label={t('items.barcodeKindTemplate')}
                  placeholder={t('items.barcodeTemplatePh')}
                  data={templates.map((u) => ({
                    value: u.id,
                    label: `${u.name} ×${u.defaultFactor}`,
                  }))}
                  value={null}
                  disabled={units.fields.length >= 10}
                  onChange={(v) => {
                    const tpl = templates.find((u) => u.id === v);
                    if (tpl)
                      units.append({ name: tpl.name, factor: tpl.defaultFactor, barcode: '' });
                  }}
                />
              )}
            </Group>
          </Stack>

          {mode === 'edit' && (
            <Switch
              label={t('entity.active')}
              checked={watch('active')}
              onChange={(e) => setValue('active', e.currentTarget.checked)}
            />
          )}
          {error && (
            <div role="alert" style={{ color: 'var(--mantine-color-red-7)' }}>
              {t(error)}
            </div>
          )}
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" loading={isSubmitting}>
              {t('common.save')}
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
};
