import { createTaskSchema, updateTaskSchema } from '@inventory/shared';
import {
  Alert,
  Button,
  Group,
  Modal,
  MultiSelect,
  ScrollArea,
  Select,
  Stack,
  Switch,
  Text,
  Textarea,
  TextInput,
} from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { api, ApiError } from '../../api/client';
import { errorKey } from '../../api/errors';
import { isoToLocalInput, localInputToIso } from '../../format';
import type { Task } from './types';
import { useWarehouseOptions } from './useWarehouseOptions';

interface FormValues {
  title: string;
  warehouseId: string;
  startsAt: string;
  assigneeIds: string[];
  blindCount: boolean;
  aggregateLocations: boolean;
  tolerancePct: string;
  // تفاوت مخفي عن غير المشرف في مهمة عمياء: لا يُعرض ولا يُرسل فيبقى كما هو. Tolerance hidden from non-supervisors on a blind task: neither shown nor sent, so it stays as is.
  toleranceHidden: boolean;
  notes: string;
  scopeCategories: string[];
  scopeSuppliers: string[];
  scopeLocationIds: string[];
  scopeItemIds: string[];
}
export const TASK_ERRORS = {
  VERSION_CONFLICT: 'tasks.versionConflict',
  TASK_NOT_EDITABLE: 'tasks.notEditable',
  INVALID_ASSIGNEE: 'tasks.invalidAssignee',
  INVALID_SCOPE_LOCATION: 'tasks.invalidScopeLocation',
  INVALID_SCOPE_ITEM: 'tasks.invalidScopeItem',
  ASSIGNEE_OUT_OF_SCOPE: 'tasks.assigneeOutOfScope',
  WAREHOUSE_INACTIVE: 'tasks.warehouseInactive',
  NO_ASSIGNEES: 'tasks.noAssignees',
  INVALID_TRANSITION: 'tasks.invalidTransition',
  NOT_FOUND: 'tasks.notFound',
  FORBIDDEN: 'common.forbidden',
};

const empty: FormValues = {
  title: '',
  warehouseId: '',
  startsAt: '',
  assigneeIds: [],
  blindCount: false,
  aggregateLocations: true,
  tolerancePct: '',
  toleranceHidden: false,
  notes: '',
  scopeCategories: [],
  scopeSuppliers: [],
  scopeLocationIds: [],
  scopeItemIds: [],
};
const fromTask = (k: Task): FormValues => ({
  title: k.title,
  warehouseId: k.warehouseId,
  startsAt: isoToLocalInput(k.startsAt),
  assigneeIds: k.assignees.map((a) => a.userId),
  blindCount: k.blindCount,
  aggregateLocations: k.aggregateLocations,
  tolerancePct: k.tolerancePct ?? '',
  toleranceHidden: k.blindCount && k.tolerancePct === null,
  notes: k.notes ?? '',
  scopeCategories: k.scopeCategories ?? [],
  scopeSuppliers: k.scopeSuppliers ?? [],
  scopeLocationIds: k.scopeLocationIds ?? [],
  scopeItemIds: k.scopeItemIds ?? [],
});

// نبني الحمولة ثم نمرّرها على مخطط الخادم نفسه (shared). Build the payload, then run it through the server's own schema (shared).
const payloadOf = (v: FormValues, mode: 'create' | 'edit', version: number) => {
  const startsAt = localInputToIso(v.startsAt);
  const tol = v.tolerancePct.trim();
  const notes = v.notes.trim();
  const base: Record<string, unknown> = {
    title: v.title,
    assigneeIds: v.assigneeIds,
    blindCount: v.blindCount,
    aggregateLocations: v.aggregateLocations,
  };
  if (mode === 'create') {
    base['warehouseId'] = v.warehouseId;
    if (startsAt) base['startsAt'] = startsAt;
    if (tol) base['tolerancePct'] = tol;
    if (notes) base['notes'] = notes;
    if (v.scopeCategories.length > 0) base['scopeCategories'] = v.scopeCategories;
    if (v.scopeSuppliers.length > 0) base['scopeSuppliers'] = v.scopeSuppliers;
    if (v.scopeLocationIds.length > 0) base['scopeLocationIds'] = v.scopeLocationIds;
    if (v.scopeItemIds.length > 0) base['scopeItemIds'] = v.scopeItemIds;
  } else {
    base['version'] = version;
    base['startsAt'] = startsAt;
    if (!(v.toleranceHidden && tol === '')) base['tolerancePct'] = tol === '' ? null : tol;
    base['notes'] = notes === '' ? null : notes;
    base['scopeCategories'] = v.scopeCategories.length > 0 ? v.scopeCategories : null;
    base['scopeSuppliers'] = v.scopeSuppliers.length > 0 ? v.scopeSuppliers : null;
    base['scopeLocationIds'] = v.scopeLocationIds.length > 0 ? v.scopeLocationIds : null;
    base['scopeItemIds'] = v.scopeItemIds.length > 0 ? v.scopeItemIds : null;
  }
  return base;
};

// القيم المختارة سابقاً تبقى في القائمة حتى لو لم تعد في الأصناف. Previously chosen values stay in the list even if no item has them any more.
const withSelected = (list: string[] | undefined, selected: string[]): string[] => [
  ...(list ?? []),
  ...selected.filter((v) => !(list ?? []).includes(v)),
];

export const TaskFormModal = ({
  opened,
  mode,
  task,
  onSubmit,
  onClose,
}: {
  opened: boolean;
  mode: 'create' | 'edit';
  task?: Task;
  onSubmit: (payload: Record<string, unknown>) => Promise<void>;
  onClose: () => void;
}) => {
  const { t } = useTranslation();
  const [error, setError] = useState<string | null>(null);
  const warehouses = useWarehouseOptions();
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
  const warehouseId = watch('warehouseId');
  useEffect(() => {
    if (opened) {
      reset(task ? fromTask(task) : empty);
      setError(null);
    }
  }, [opened, task, reset]);

  // من يصحّ إسناده في هذا المستودع فقط (الخادم يرفض غيرهم). Only people assignable in this warehouse (the server rejects anyone else).
  const people = useQuery({
    queryKey: ['assignable', warehouseId],
    queryFn: async () =>
      (
        await api.get<{ id: string; displayName: string }[]>(
          `/tasks/assignable-users?warehouseId=${warehouseId}`,
        )
      ).data,
    enabled: opened && warehouseId !== '',
    retry: false,
  });
  // الفئات والموردون المتاحون للنطاق؛ إن رُفض الطلب (بلا صلاحية) يبقى الحقلان معطّلين والمهمة بلا نطاق.
  // Categories and suppliers to pick a scope from; if denied (no permission) the fields stay disabled and the task has no scope.
  const scopeOpts = useQuery({
    queryKey: ['task-scope-options'],
    queryFn: async () =>
      (await api.get<{ categories: string[]; suppliers: string[] }>('/tasks/scope-options')).data,
    enabled: opened,
    retry: false,
  });
  const peopleDenied = people.error instanceof ApiError && people.error.status === 403;
  // مواقع المستودع المختار لحصر النطاق؛ فشل الطلب (بلا صلاحية) يترك الحقل بلا خيارات
  // لكن القيم المختارة سابقاً تبقى في النموذج فلا تُمسح عند الحفظ.
  // The chosen warehouse's locations for the scope restriction; a failed request (no
  // permission) leaves the field without options, but previously chosen values stay in
  // the form so saving never clears them.
  const locations = useQuery({
    queryKey: ['task-scope-locations', warehouseId],
    queryFn: async () => {
      try {
        return (
          await api.get<{ id: string; code: string; name: string; active: boolean }[]>(
            `/warehouses/${warehouseId}/locations`,
          )
        ).data;
      } catch {
        return [];
      }
    },
    enabled: opened && warehouseId !== '',
    retry: false,
  });
  // بحث أصناف النطاق في الخادم (كقسم ربط المادة المجهولة)؛ المختارة تُحفظ بأسمائها.
  // Server search for scope items (like the pending link section); chosen ones keep their labels.
  const [itemTerm, setItemTerm] = useState('');
  const [itemDebounced, setItemDebounced] = useState('');
  const [itemLabels, setItemLabels] = useState<Map<string, string>>(new Map());
  useEffect(() => {
    const id = setTimeout(() => setItemDebounced(itemTerm.trim()), 300);
    return () => clearTimeout(id);
  }, [itemTerm]);
  const scopeItemsFound = useQuery({
    queryKey: ['items', 'scope-search', itemDebounced],
    queryFn: async () =>
      (
        await api.get<{ id: string; name: string; barcode: string }[]>(
          `/items?page=1&pageSize=10&sort=name&active=true&q=${encodeURIComponent(itemDebounced)}`,
        )
      ).data,
    enabled: opened && itemDebounced.length >= 2,
    retry: false,
  });
  // أسماء الأصناف المختارة سابقاً تُجلب مرة عند الفتح. Labels of previously chosen items load once on open.
  useEffect(() => {
    if (!opened || !task || (task.scopeItemIds ?? []).length === 0) return;
    let live = true;
    void Promise.all(
      (task.scopeItemIds ?? []).map(async (itemId) => {
        try {
          const r = await api.get<{ id: string; name: string; barcode: string }>(
            `/items/${itemId}`,
          );
          return [itemId, `${r.data.name} (${r.data.barcode})`] as const;
        } catch {
          return [itemId, itemId] as const;
        }
      }),
    ).then((pairs) => {
      if (live) setItemLabels((prev) => new Map([...prev, ...pairs]));
    });
    return () => {
      live = false;
    };
  }, [opened, task]);

  const submit = handleSubmit(async (v) => {
    setError(null);
    const payload = payloadOf(v, mode, task?.version ?? 1);
    const parsed = (mode === 'create' ? createTaskSchema : updateTaskSchema).safeParse(payload);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const head = issue.path[0];
        if (typeof head === 'string' && head in empty)
          setFieldError(head as keyof FormValues, { message: 'invalid' });
      }
      return;
    }
    try {
      await onSubmit(payload);
    } catch (e) {
      setError(errorKey(e, TASK_ERRORS));
    }
  });

  const options = (people.data ?? []).map((p) => ({ value: p.id, label: p.displayName }));
  // المسندون الحاليون يبقون ظاهرين حتى لو خرجوا من القائمة. Current assignees stay visible even if they dropped out of the list.
  for (const a of task?.assignees ?? [])
    if (!options.some((o) => o.value === a.userId))
      options.push({ value: a.userId, label: a.displayName });

  return (
    <Modal
      closeButtonProps={{ 'aria-label': t('common.closeDialog') }}
      opened={opened}
      onClose={onClose}
      title={t(mode === 'create' ? 'tasks.add' : 'tasks.edit')}
      centered
      size="lg"
      scrollAreaComponent={ScrollArea.Autosize}
    >
      <form onSubmit={submit} noValidate>
        <Stack>
          <TextInput
            label={t('tasks.name')}
            required
            {...register('title')}
            error={errors.title ? t('tasks.titleInvalid') : undefined}
          />
          {mode === 'create' ? (
            <Controller
              control={control}
              name="warehouseId"
              render={({ field }) => (
                <Select
                  label={t('tasks.warehouse')}
                  required
                  searchable
                  data={(warehouses.data ?? []).map((w) => ({
                    value: w.id,
                    label: `${w.code} — ${w.name}`,
                  }))}
                  value={field.value || null}
                  onChange={(v) => {
                    field.onChange(v ?? '');
                    setValue('assigneeIds', []);
                    // مواقع المستودع السابق لا تصلح للجديد. The previous warehouse's locations do not fit the new one.
                    setValue('scopeLocationIds', []);
                  }}
                  error={errors.warehouseId ? t('tasks.warehouseRequired') : undefined}
                />
              )}
            />
          ) : (
            <Text>
              <Text span fw={600}>
                {t('tasks.warehouse')}:{' '}
              </Text>
              {task?.warehouseName}
            </Text>
          )}
          <TextInput
            type="datetime-local"
            label={t('tasks.startsAt')}
            {...register('startsAt')}
            error={errors.startsAt ? t('tasks.startsAtInvalid') : undefined}
          />
          {peopleDenied && <Alert color="orange">{t('tasks.assigneesDenied')}</Alert>}
          <Controller
            control={control}
            name="assigneeIds"
            render={({ field }) => (
              <MultiSelect
                label={t('tasks.assignees')}
                description={warehouseId ? t('tasks.assigneesHint') : t('tasks.pickWarehouseFirst')}
                searchable
                disabled={!warehouseId || peopleDenied}
                data={options}
                value={field.value}
                onChange={field.onChange}
                error={errors.assigneeIds ? t('tasks.assigneesInvalid') : undefined}
              />
            )}
          />
          <Controller
            control={control}
            name="scopeCategories"
            render={({ field }) => (
              <MultiSelect
                label={t('tasks.scopeCategories')}
                description={t('tasks.scopeHint')}
                searchable
                clearable
                clearButtonProps={{ 'aria-label': t('tasks.scopeClear') }}
                disabled={!scopeOpts.data && field.value.length === 0}
                data={withSelected(scopeOpts.data?.categories, field.value)}
                value={field.value}
                onChange={field.onChange}
                error={errors.scopeCategories ? t('tasks.scopeInvalid') : undefined}
              />
            )}
          />
          <Controller
            control={control}
            name="scopeSuppliers"
            render={({ field }) => (
              <MultiSelect
                label={t('tasks.scopeSuppliers')}
                searchable
                clearable
                clearButtonProps={{ 'aria-label': t('tasks.scopeClear') }}
                disabled={!scopeOpts.data && field.value.length === 0}
                data={withSelected(scopeOpts.data?.suppliers, field.value)}
                value={field.value}
                onChange={field.onChange}
                error={errors.scopeSuppliers ? t('tasks.scopeInvalid') : undefined}
              />
            )}
          />
          <Controller
            control={control}
            name="scopeLocationIds"
            render={({ field }) => (
              <MultiSelect
                label={t('tasks.scopeLocations')}
                description={
                  warehouseId ? t('tasks.scopeLocationsHint') : t('tasks.pickWarehouseFirst')
                }
                searchable
                clearable
                clearButtonProps={{ 'aria-label': t('tasks.scopeClear') }}
                disabled={!warehouseId}
                data={[
                  ...(locations.data ?? []).map((l) => ({
                    value: l.id,
                    label: `${l.code} · ${l.name}`,
                    disabled: !l.active && !field.value.includes(l.id),
                  })),
                  ...field.value
                    .filter((id) => !(locations.data ?? []).some((l) => l.id === id))
                    .map((id) => ({ value: id, label: id })),
                ]}
                value={field.value}
                onChange={field.onChange}
                error={errors.scopeLocationIds ? t('tasks.scopeInvalid') : undefined}
              />
            )}
          />
          <Controller
            control={control}
            name="scopeItemIds"
            render={({ field }) => (
              <MultiSelect
                label={t('tasks.scopeItems')}
                description={t('tasks.scopeItemsHint')}
                placeholder={t('tasks.scopeItemsSearch')}
                searchable
                clearable
                clearButtonProps={{ 'aria-label': t('tasks.scopeClear') }}
                data={[
                  ...(scopeItemsFound.data ?? []).map((i) => ({
                    value: i.id,
                    label: `${i.name} (${i.barcode})`,
                  })),
                  ...field.value
                    .filter((id) => !(scopeItemsFound.data ?? []).some((i) => i.id === id))
                    .map((id) => ({ value: id, label: itemLabels.get(id) ?? id })),
                ]}
                value={field.value}
                onSearchChange={setItemTerm}
                // البحث يجري في الخادم فلا نرشّح محلياً. Search runs on the server, so no local filtering.
                filter={({ options: all }) => all}
                nothingFoundMessage={
                  itemDebounced.length >= 2 ? t('pending.linkNone') : t('pending.linkType')
                }
                onChange={(values) => {
                  setItemLabels((prev) => {
                    const next = new Map(prev);
                    for (const i of scopeItemsFound.data ?? [])
                      next.set(i.id, `${i.name} (${i.barcode})`);
                    return next;
                  });
                  field.onChange(values);
                }}
                error={errors.scopeItemIds ? t('tasks.scopeInvalid') : undefined}
              />
            )}
          />
          <Switch
            label={t('tasks.blindCount')}
            description={t('tasks.blindCountHint')}
            checked={watch('blindCount')}
            onChange={(e) => setValue('blindCount', e.currentTarget.checked)}
          />
          <Switch
            label={t('tasks.aggregateLocations')}
            description={t('tasks.aggregateLocationsHint')}
            checked={watch('aggregateLocations')}
            onChange={(e) => setValue('aggregateLocations', e.currentTarget.checked)}
          />
          <TextInput
            label={t('tasks.tolerancePct')}
            description={
              watch('toleranceHidden') ? t('tasks.toleranceHidden') : t('tasks.toleranceHint')
            }
            disabled={watch('toleranceHidden')}
            {...register('tolerancePct')}
            error={errors.tolerancePct ? t('items.fieldInvalid') : undefined}
          />
          <Textarea
            label={t('tasks.notes')}
            autosize
            minRows={2}
            {...register('notes')}
            error={errors.notes ? t('tasks.notesInvalid') : undefined}
          />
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
