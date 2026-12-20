import { createUnitTemplateSchema, updateUnitTemplateSchema } from '@inventory/shared';
import {
  Alert,
  Badge,
  Button,
  Card,
  Group,
  Modal,
  Select,
  SimpleGrid,
  Skeleton,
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
import type { Item } from '../items/types';
import type { UnitTemplate } from './types';

const UNIT_ERRORS = {
  VALIDATION_ERROR: 'units.duplicate',
  VERSION_CONFLICT: 'units.versionConflict',
  NOT_FOUND: 'units.notFound',
  BARCODE_TAKEN: 'items.barcodeTaken',
  FORBIDDEN: 'common.forbidden',
};

// شاشة الوحدات على مستوى الشركة: قوالب (كرتونة ×12، صندوق ×24) تُطبَّق على الأصناف،
// ومعامل وحدة الصنف يبقى قابلاً للتعديل لكل صنف من بطاقته.
// The company Units screen: templates (carton ×12, box ×24) applied to items, while each
// item unit's factor stays editable per item from its card.
export const UnitsPage = () => {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const canUpdate = usePermission('inventory.item.update');
  const [editing, setEditing] = useState<UnitTemplate | 'new' | null>(null);
  const [applying, setApplying] = useState<UnitTemplate | null>(null);
  const [deleting, setDeleting] = useState<UnitTemplate | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const list = useQuery({
    queryKey: ['unit-templates'],
    queryFn: async () => (await api.get<UnitTemplate[]>('/unit-templates')).data,
  });
  const refresh = async (): Promise<void> => {
    await qc.invalidateQueries({ queryKey: ['unit-templates'] });
  };
  const remove = useMutation({
    mutationFn: (id: string) => api.del(`/unit-templates/${id}`),
    onSuccess: refresh,
  });

  if (list.isPending) return <Skeleton height={160} />;
  if (list.isError)
    return (
      <Alert color="red" role="alert">
        {t(errorKey(list.error, UNIT_ERRORS))}
      </Alert>
    );
  const rows = list.data;

  return (
    <Stack>
      <Group justify="space-between" align="flex-start">
        <div>
          <Title order={1} size="h2">
            {t('units.title')}
          </Title>
          <Text c="dimmed" maw={720}>
            {t('units.hint')}
          </Text>
        </div>
        {canUpdate && <Button onClick={() => setEditing('new')}>{t('units.add')}</Button>}
      </Group>
      {notice && (
        <Alert color="teal" role="status" onClose={() => setNotice(null)} withCloseButton>
          {t(notice)}
        </Alert>
      )}
      {rows.length === 0 ? (
        <Text c="dimmed">{t('units.empty')}</Text>
      ) : (
        <SimpleGrid cols={{ base: 1, sm: 2, lg: 3 }}>
          {rows.map((u) => (
            <Card key={u.id} withBorder>
              <Stack gap="xs">
                <Group justify="space-between" align="flex-start">
                  <Title order={2} size="h4">
                    {u.name}
                  </Title>
                  <Badge variant="light" color="teal">
                    ×{u.defaultFactor}
                  </Badge>
                </Group>
                {u.description && <Text size="sm">{u.description}</Text>}
                <Text size="sm" c="dimmed">
                  {t('units.itemCount', { count: u.itemCount })}
                </Text>
                {canUpdate && (
                  <Group>
                    <Button size="sm" onClick={() => setApplying(u)}>
                      {t('units.apply')}
                    </Button>
                    <Button size="sm" variant="default" onClick={() => setEditing(u)}>
                      {t('common.edit')}
                    </Button>
                    <Button size="sm" variant="light" color="red" onClick={() => setDeleting(u)}>
                      {t('common.delete')}
                    </Button>
                  </Group>
                )}
              </Stack>
            </Card>
          ))}
        </SimpleGrid>
      )}

      {editing && (
        <TemplateModal
          template={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            await refresh();
          }}
        />
      )}
      {applying && (
        <ApplyModal
          template={applying}
          onClose={() => setApplying(null)}
          onApplied={async () => {
            setApplying(null);
            setNotice('units.applyDone');
            await refresh();
            await qc.invalidateQueries({ queryKey: ['items'] });
          }}
        />
      )}
      <ConfirmDialog
        opened={deleting !== null}
        title={t('units.deleteTitle')}
        message={t('units.deleteMessage', { name: deleting?.name ?? '' })}
        confirmLabel={t('common.delete')}
        loading={remove.isPending}
        onConfirm={() => {
          if (deleting) remove.mutate(deleting.id, { onSuccess: () => setDeleting(null) });
        }}
        onClose={() => setDeleting(null)}
      />
    </Stack>
  );
};

const TemplateModal = ({
  template,
  onClose,
  onSaved,
}: {
  template: UnitTemplate | null;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) => {
  const { t } = useTranslation();
  const [name, setName] = useState(template?.name ?? '');
  const [factor, setFactor] = useState(template?.defaultFactor ?? '');
  const [description, setDescription] = useState(template?.description ?? '');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const submit = async (): Promise<void> => {
    setError(null);
    const body = {
      name: name.trim(),
      defaultFactor: factor.trim(),
      ...(description.trim() !== '' ? { description: description.trim() } : {}),
    };
    const parsed = template
      ? updateUnitTemplateSchema.safeParse({ version: template.version, ...body })
      : createUnitTemplateSchema.safeParse(body);
    if (!parsed.success) return setError('items.factorInvalid');
    setSaving(true);
    try {
      if (template)
        await api.patch(`/unit-templates/${template.id}`, {
          version: template.version,
          ...body,
          description: description.trim() === '' ? null : description.trim(),
        });
      else await api.post('/unit-templates', body);
      await onSaved();
    } catch (e) {
      setError(errorKey(e, UNIT_ERRORS));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      opened
      onClose={onClose}
      title={t(template ? 'units.edit' : 'units.add')}
      centered
      closeButtonProps={{ 'aria-label': t('common.closeDialog') }}
    >
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <Stack>
          <TextInput
            label={t('units.name')}
            placeholder={t('units.namePh')}
            required
            value={name}
            onChange={(e) => setName(e.currentTarget.value)}
          />
          <TextInput
            label={t('units.defaultFactor')}
            placeholder={t('units.factorPh')}
            required
            inputMode="decimal"
            value={factor}
            onChange={(e) => setFactor(e.currentTarget.value)}
          />
          <TextInput
            label={t('units.description')}
            value={description}
            onChange={(e) => setDescription(e.currentTarget.value)}
          />
          {error && (
            <Alert color="red" role="alert">
              {t(error)}
            </Alert>
          )}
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

const ApplyModal = ({
  template,
  onClose,
  onApplied,
}: {
  template: UnitTemplate;
  onClose: () => void;
  onApplied: () => Promise<void>;
}) => {
  const { t } = useTranslation();
  const [term, setTerm] = useState('');
  const [itemId, setItemId] = useState<string | null>(null);
  const [factor, setFactor] = useState(template.defaultFactor);
  const [barcode, setBarcode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const items = useQuery({
    queryKey: ['items', 'apply-search', term],
    queryFn: async () =>
      (await api.get<Item[]>(`/items?q=${encodeURIComponent(term)}&pageSize=20&includeHidden=true`))
        .data,
  });

  const submit = async (): Promise<void> => {
    setError(null);
    if (!itemId) return setError('units.applyItemPh');
    setSaving(true);
    try {
      await api.post(`/unit-templates/${template.id}/apply`, {
        itemId,
        ...(factor.trim() !== '' && factor.trim() !== template.defaultFactor
          ? { factor: factor.trim() }
          : {}),
        ...(barcode.trim() !== '' ? { barcode: barcode.trim() } : {}),
      });
      await onApplied();
    } catch (e) {
      setError(errorKey(e, UNIT_ERRORS));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      opened
      onClose={onClose}
      title={t('units.applyTitle', { name: template.name })}
      centered
      closeButtonProps={{ 'aria-label': t('common.closeDialog') }}
    >
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <Stack>
          <Text size="sm" c="dimmed">
            {t('units.applyHint')}
          </Text>
          <TextInput
            label={t('units.applyItemSearch')}
            value={term}
            onChange={(e) => setTerm(e.currentTarget.value)}
          />
          <Select
            label={t('units.applyItem')}
            placeholder={t('units.applyItemPh')}
            required
            searchable
            data={(items.data ?? []).map((i) => ({
              value: i.id,
              label: `${i.name} (${i.barcode})`,
            }))}
            value={itemId}
            onChange={setItemId}
          />
          <Group grow align="flex-start">
            <TextInput
              label={t('units.applyFactor')}
              inputMode="decimal"
              value={factor}
              onChange={(e) => setFactor(e.currentTarget.value)}
            />
            <TextInput
              label={t('units.applyBarcode')}
              dir="ltr"
              value={barcode}
              onChange={(e) => setBarcode(e.currentTarget.value)}
            />
          </Group>
          {error && (
            <Alert color="red" role="alert">
              {t(error)}
            </Alert>
          )}
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" loading={saving}>
              {t('units.apply')}
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
};
