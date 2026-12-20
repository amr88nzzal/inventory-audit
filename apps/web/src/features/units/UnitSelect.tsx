import { Alert, Button, Group, Select, Stack, Text, TextInput } from '@mantine/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import { errorKey } from '../../api/errors';
import type { UnitTemplate } from './types';

export interface UnitChoice {
  name: string;
  templateId: string | null;
  /** المعامل الافتراضي للقالب عند الاختيار؛ يبقى قابلاً للتعديل لهذا الصنف. */
  factor?: string;
}

const NEW = '__new__';
const LEGACY = '__legacy__';

// خانة الوحدة قائمة منسدلة بوحدات الشركة (قوالب شاشة الوحدات) تعرض الاسم والمعامل
// الافتراضي، واختيارها يعبّئ الوحدة ومعاملها ويربط القالب. «وحدة جديدة…» تنشئ قالباً
// من نفس المكان ثم تختاره، والوحدة الحالية غير المرتبطة بقالب تبقى ظاهرة وقابلة للحفظ.
// The unit field is a dropdown of the company's units (Units-screen templates) showing
// name and default factor; choosing one fills the unit and its factor and links the
// template. "New unit…" creates a template in place and selects it, and a current unit
// not linked to a template stays visible and savable.
export const UnitSelect = ({
  name,
  templateId,
  onChange,
  label,
  ariaLabel,
  error,
}: {
  name: string;
  templateId: string | null;
  onChange: (choice: UnitChoice) => void;
  label?: string | undefined;
  ariaLabel?: string | undefined;
  error?: string | undefined;
}) => {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [newFactor, setNewFactor] = useState('');
  const [createError, setCreateError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const templatesQuery = useQuery({
    queryKey: ['unit-templates'],
    queryFn: async () => (await api.get<UnitTemplate[]>('/unit-templates')).data,
  });
  const templates = templatesQuery.data ?? [];
  const legacy = name.trim() !== '' && !templateId;
  const value = creating ? NEW : templateId ? templateId : legacy ? LEGACY : null;

  const create = async (): Promise<void> => {
    setCreateError(null);
    setSaving(true);
    try {
      const created = (
        await api.post<UnitTemplate>('/unit-templates', {
          name: newName.trim(),
          defaultFactor: newFactor.trim(),
        })
      ).data;
      await qc.invalidateQueries({ queryKey: ['unit-templates'] });
      setCreating(false);
      setNewName('');
      setNewFactor('');
      onChange({ name: created.name, templateId: created.id, factor: created.defaultFactor });
    } catch (e) {
      setCreateError(
        errorKey(e, { VALIDATION_ERROR: 'units.duplicate', FORBIDDEN: 'common.forbidden' }),
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <Stack gap="xs">
      <Select
        label={label ?? t('items.unitNameLabel')}
        aria-label={ariaLabel}
        placeholder={t('items.unitSelectPh')}
        required
        searchable
        nothingFoundMessage={t('items.unitNoTemplates')}
        data={[
          ...(legacy ? [{ value: LEGACY, label: t('items.unitCurrent', { name }) }] : []),
          ...templates.map((u) => ({ value: u.id, label: `${u.name} ×${u.defaultFactor}` })),
          { value: NEW, label: t('items.unitNewOption') },
        ]}
        value={value}
        error={error}
        onChange={(v) => {
          if (v === NEW) {
            setCreating(true);
            return;
          }
          setCreating(false);
          if (v === LEGACY) {
            onChange({ name, templateId: null });
            return;
          }
          const tpl = templates.find((u) => u.id === v);
          if (tpl) onChange({ name: tpl.name, templateId: tpl.id, factor: tpl.defaultFactor });
        }}
      />
      {!templatesQuery.isLoading && templates.length === 0 && !creating && (
        <Text size="sm" c="dimmed">
          {t('items.unitNoTemplates')}
        </Text>
      )}
      {creating && (
        <Stack gap="xs">
          <Text size="sm" c="dimmed">
            {templates.length === 0 ? t('items.unitNoTemplates') : t('items.unitCreateHint')}
          </Text>
          <Group grow align="flex-start">
            <TextInput
              label={t('units.name')}
              placeholder={t('units.namePh')}
              required
              value={newName}
              onChange={(e) => setNewName(e.currentTarget.value)}
            />
            <TextInput
              label={t('units.defaultFactor')}
              placeholder={t('units.factorPh')}
              required
              inputMode="decimal"
              value={newFactor}
              onChange={(e) => setNewFactor(e.currentTarget.value)}
            />
          </Group>
          {createError && (
            <Alert color="red" role="alert">
              {t(createError)}
            </Alert>
          )}
          <Group>
            <Button
              size="sm"
              loading={saving}
              disabled={newName.trim() === '' || newFactor.trim() === ''}
              onClick={() => void create()}
            >
              {t('items.unitCreate')}
            </Button>
            <Button size="sm" variant="default" onClick={() => setCreating(false)}>
              {t('common.cancel')}
            </Button>
          </Group>
        </Stack>
      )}
    </Stack>
  );
};
