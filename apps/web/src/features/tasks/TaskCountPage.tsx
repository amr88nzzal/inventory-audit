import { scanEventSchema } from '@inventory/shared';
import {
  Alert,
  Button,
  Group,
  Paper,
  Select,
  Skeleton,
  Stack,
  Table,
  Text,
  TextInput,
  Title,
  VisuallyHidden,
} from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { api, ApiError } from '../../api/client';
import { errorKey } from '../../api/errors';
import { usePermission } from '../../auth/AuthProvider';
import { RegisterUnknownModal } from '../pending-items/RegisterUnknownModal';
import { parseScansSearch } from './TaskScansPage';
import type { Task } from './types';

interface ScanResult {
  id: string;
  status: 'created' | 'duplicate' | 'rejected';
  code?: string;
  unknownItem?: boolean;
}
interface Entry {
  id: string;
  barcode: string;
  // موقع الإدخال: للعرض ولإبقائه عند تعديل الكمية. The entry's location: shown, and kept when the quantity is edited.
  locationId: string | null;
  locationCode: string | null;
  // اسم الصنف إن عُرف (بحث بعد التسجيل، لا يمنعه). The item name if known (a lookup after saving, never blocking it).
  name: string | null;
  quantity: string;
  status: 'created' | 'duplicate';
  unknownItem: boolean;
}
// رفض الخادم لحدث العدّ بحسب رمزه. The server's refusal of a count event, by code.
const REJECT_ERRORS: Record<string, string> = {
  RECOUNT_RESTRICTED: 'scans.errRecount',
  INVALID_LOCATION: 'count.errGeneric',
  IDEMPOTENCY_KEY_REUSED: 'count.errGeneric',
};
// آخر 6 إدخالات تكفي للتأكد دون إطالة الصفحة. The last 6 entries are enough to double-check without a long page.
const KEEP = 6;
type Tone = 'success' | 'error' | 'warning';
interface Outcome {
  tone: Tone;
  title: string;
  detail: string;
}
// ألوان الحالة من متغيرات ثيم Mantine (لا ألوان يدوية). Status colours from Mantine theme variables (no hand-written colours).
const TONE_BG: Record<Tone, string> = {
  success: 'var(--mantine-color-green-filled)',
  error: 'var(--mantine-color-red-filled)',
  warning: 'var(--mantine-color-orange-filled)',
};

// العدّ من المتصفح: حقل الباركود يستقبل قارئ USB (يكتب ثم Enter) أو الإدخال اليدوي. كل إدخال حدث واحد
// بمعرّف ثابت عند إعادة المحاولة بعد انقطاع الشبكة، فلا يتكرر العدّ.
// Counting from the browser: the barcode field takes a USB scanner (types then Enter) or manual entry.
// Each entry is one event whose id is kept across a network retry, so it never double-counts.
export const TaskCountPage = ({ id }: { id: string }) => {
  const { t } = useTranslation();
  const [barcode, setBarcode] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [entries, setEntries] = useState<Entry[]>([]);
  // الموقع الحالي (اختياري): يُحفظ لكل مهمة في المتصفح. The current location (optional): remembered per task in the browser.
  const [locationId, setLocationId] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  // تعديل كمية إدخال: معرّفه والنص الجديد. Editing an entry's quantity: its id and the new text.
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const canRegister = usePermission('inventory.pending_item.create');
  const [registering, setRegistering] = useState<string | null>(null);
  const [registered, setRegistered] = useState<string | null>(null);
  const barcodeRef = useRef<HTMLInputElement>(null);
  // معرّف الحدث المعلّق بعد فشل شبكة. The id of an event left pending by a network failure.
  const pending = useRef<{ key: string; id: string } | null>(null);

  const task = useQuery({
    queryKey: ['task', id],
    queryFn: async () => (await api.get<Task>(`/tasks/${id}`)).data,
    retry: false,
  });

  const warehouseId = task.data?.warehouseId;
  const locations = useQuery({
    queryKey: ['task-locations', warehouseId],
    enabled: Boolean(warehouseId),
    // عدم الصلاحية أو أي فشل = لا قائمة فيعمل العدّ بلا موقع. No permission or any failure = no list, so counting works without a location.
    queryFn: async () => {
      try {
        return (
          await api.get<{ id: string; code: string; name: string; active: boolean }[]>(
            `/warehouses/${warehouseId}/locations`,
          )
        ).data.filter((l) => l.active);
      } catch {
        return [];
      }
    },
    retry: false,
  });
  const locationOptions = (locations.data ?? []).map((l) => ({
    value: l.id,
    label: `${l.code} · ${l.name}`,
  }));
  const locKey = `inventory.location.${id}`;
  useEffect(() => {
    if (!locations.data) return;
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(locKey);
    } catch {
      saved = null;
    }
    setLocationId(saved && locations.data.some((l) => l.id === saved) ? saved : null);
  }, [locations.data, locKey]);
  const pickLocation = (v: string | null) => {
    setLocationId(v);
    try {
      if (v) localStorage.setItem(locKey, v);
      else localStorage.removeItem(locKey);
    } catch {
      /* التخزين غير متاح: يبقى الاختيار في الذاكرة. Storage unavailable: the choice stays in memory. */
    }
  };
  const locationCodeOf = (lid: string | null) =>
    (locations.data ?? []).find((l) => l.id === lid)?.code ?? null;

  const running = task.data?.status === 'in_progress';
  // التركيز الأولي لتجهيز القارئ للمسح الفوري. Initial focus so a scanner can fire at once.
  useEffect(() => {
    if (running) barcodeRef.current?.focus();
  }, [running]);

  const submit = async (ev: FormEvent) => {
    ev.preventDefault();
    if (busy) return;
    const code = barcode.trim();
    const qty = quantity.trim();
    const key = `${code}|${qty}|${locationId ?? ''}`;
    const eventId = pending.current?.key === key ? pending.current.id : crypto.randomUUID();
    const parsed = scanEventSchema.safeParse({
      id: eventId,
      kind: 'count',
      barcode: code,
      quantity: qty,
      scannedAt: new Date().toISOString(),
      ...(locationId ? { locationId } : {}),
    });
    if (!parsed.success) {
      setError(code && /^\S+$/u.test(code) ? 'count.errQuantity' : 'count.errBarcode');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<ScanResult[]>(`/tasks/${id}/scans`, { events: [parsed.data] });
      pending.current = null;
      const res = r.data[0];
      if (!res || res.status === 'rejected') {
        setError(REJECT_ERRORS[res?.code ?? ''] ?? 'count.errGeneric');
        return;
      }
      const unknownItem = res.unknownItem === true;
      let name: string | null = null;
      if (!unknownItem && res.status !== 'duplicate') {
        // الاسم للتأكد فقط؛ فشل البحث (صلاحية أو شبكة) لا يمسّ العدّ المسجَّل. For confirmation only; a failed lookup never touches the saved count.
        try {
          name = (await api.get<{ name: string }>(`/items/by-barcode/${encodeURIComponent(code)}`))
            .data.name;
        } catch {
          name = null;
        }
      }
      setOutcome(
        res.status === 'duplicate'
          ? { tone: 'warning', title: code, detail: t('count.resultDuplicate') }
          : unknownItem
            ? { tone: 'error', title: t('count.resultUnknown'), detail: code }
            : { tone: 'success', title: name ?? code, detail: t('count.resultSaved', { qty }) },
      );
      const entry: Entry = {
        id: res.id,
        barcode: code,
        locationId,
        locationCode: locationCodeOf(locationId),
        name,
        quantity: qty,
        status: res.status === 'duplicate' ? 'duplicate' : 'created',
        unknownItem,
      };
      setEntries((prev) => [entry, ...prev].slice(0, KEEP));
      setBarcode('');
      setQuantity('1');
    } catch (e) {
      // الشبكة: نُبقي المعرّف ليُعاد الإرسال بأمان. Network: keep the id so a resend is safe.
      if (e instanceof ApiError && e.code === 'NETWORK') pending.current = { key, id: eventId };
      setError(
        e instanceof ApiError
          ? errorKey(e, {
              TASK_NOT_RUNNING: 'scans.errNotRunning',
              NOT_FOUND: 'scans.errNotAssigned',
            })
          : 'count.errGeneric',
      );
    } finally {
      setBusy(false);
      barcodeRef.current?.focus();
    }
  };

  // تعديل الكمية: السجل للإضافة فقط، فنُبطل الإدخال القديم ونضيف عدّاً جديداً بالكمية الصحيحة في دفعة واحدة.
  // Quantity edit: the log is append-only, so void the old entry and add a new count with the right quantity in one batch.
  const saveEdit = async (entry: Entry) => {
    if (!editing) return;
    const text = editing.text.trim();
    const at = new Date().toISOString();
    const newId = crypto.randomUUID();
    const parsed = scanEventSchema.safeParse({
      id: newId,
      kind: 'count',
      barcode: entry.barcode,
      quantity: text,
      scannedAt: at,
      ...(entry.locationId ? { locationId: entry.locationId } : {}),
    });
    if (!parsed.success || Number(text) === Number(entry.quantity)) {
      setEditError('count.errQuantity');
      return;
    }
    setEditError(null);
    try {
      const r = await api.post<ScanResult[]>(`/tasks/${id}/scans`, {
        events: [
          { id: crypto.randomUUID(), kind: 'void', voidsId: entry.id, scannedAt: at },
          parsed.data,
        ],
      });
      if (r.data.length < 2 || r.data.some((x) => x.status === 'rejected')) {
        setEditError('count.errEdit');
        return;
      }
      setEntries((prev) =>
        prev.map((e) => (e.id === entry.id ? { ...e, id: newId, quantity: text } : e)),
      );
      setEditing(null);
    } catch {
      setEditError('count.errEdit');
    }
  };

  if (task.isError)
    return (
      <Alert color="red">
        {t(
          task.error instanceof ApiError && task.error.status === 404
            ? 'tasks.notFound'
            : errorKey(task.error),
        )}
      </Alert>
    );
  if (!task.data) return <Skeleton height={160} />;
  const k = task.data;

  return (
    <Stack>
      <Link to="/tasks/$id" params={{ id }}>
        {t('count.back')}
      </Link>
      <Title order={1} size="h2">
        {`${t('count.title')} — #${k.taskNo} ${k.title}`}
      </Title>
      {!running && <Alert color="orange">{t('count.notRunning')}</Alert>}
      {locationOptions.length > 0 && (
        <Select
          label={t('count.location')}
          description={t('count.locationHint')}
          data={locationOptions}
          value={locationId}
          onChange={pickLocation}
          placeholder={t('count.noLocation')}
          clearable
          searchable
          disabled={!running}
          maw={420}
        />
      )}
      <form onSubmit={(e) => void submit(e)} noValidate>
        <Group align="flex-end">
          <TextInput
            ref={barcodeRef}
            label={t('count.barcode')}
            description={t('count.barcodeHint')}
            value={barcode}
            onChange={(e) => setBarcode(e.currentTarget.value)}
            disabled={!running}
            autoComplete="off"
            dir="ltr"
          />
          <TextInput
            label={t('count.quantity')}
            value={quantity}
            onChange={(e) => setQuantity(e.currentTarget.value)}
            disabled={!running}
            inputMode="decimal"
            w={120}
            dir="ltr"
          />
          <Button type="submit" loading={busy} disabled={!running}>
            {t('count.add')}
          </Button>
        </Group>
      </form>
      {outcome && (
        <Paper
          role="status"
          p="md"
          radius="md"
          c="white"
          style={{ background: TONE_BG[outcome.tone] }}
          data-tone={outcome.tone}
        >
          <Text fw={800} size="xl" c="white">
            {outcome.title}
          </Text>
          <Text c="white" dir="auto">
            {outcome.detail}
          </Text>
        </Paper>
      )}
      {registered && (
        <Alert color="green">{t('pending.registered', { barcode: registered })}</Alert>
      )}
      {registering && (
        <RegisterUnknownModal
          barcode={registering}
          onClose={() => setRegistering(null)}
          onDone={() => {
            setRegistered(registering);
            setRegistering(null);
          }}
        />
      )}
      {error && (
        <Alert color="red" role="alert">
          {t(error)}
        </Alert>
      )}
      <Title order={2} size="h4">
        {t('count.recent')}
      </Title>
      {editError && (
        <Alert color="red" role="alert">
          {t(editError)}
        </Alert>
      )}
      {entries.length === 0 ? (
        <Text c="dimmed">{t('count.none')}</Text>
      ) : (
        <Table>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>{t('count.barcode')}</Table.Th>
              <Table.Th>{t('count.quantity')}</Table.Th>
              <Table.Th>{t('count.state')}</Table.Th>
              <Table.Th>
                <VisuallyHidden>{t('count.actions')}</VisuallyHidden>
              </Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {entries.map((e) => (
              <Table.Tr key={e.id}>
                <Table.Td dir="ltr">
                  {e.name ? (
                    <>
                      <Text span fw={600} dir="auto">
                        {e.name}
                      </Text>
                      <Text c="dimmed" size="xs">
                        {e.barcode}
                      </Text>
                    </>
                  ) : (
                    e.barcode
                  )}
                  {e.locationCode && (
                    <Text c="dimmed" size="xs" dir="auto">
                      {`${t('count.location')}: ${e.locationCode}`}
                    </Text>
                  )}
                </Table.Td>
                <Table.Td dir="ltr">
                  {editing?.id === e.id ? (
                    <TextInput
                      aria-label={t('count.newQuantity')}
                      value={editing.text}
                      onChange={(ev) => setEditing({ id: e.id, text: ev.currentTarget.value })}
                      inputMode="decimal"
                      w={90}
                      dir="ltr"
                    />
                  ) : (
                    e.quantity
                  )}
                </Table.Td>
                <Table.Td>
                  {e.status === 'duplicate'
                    ? t('count.duplicate')
                    : e.unknownItem
                      ? t('count.unknown')
                      : t('count.saved')}
                </Table.Td>
                <Table.Td>
                  {e.status !== 'duplicate' &&
                    (editing?.id === e.id ? (
                      <Group gap="xs" wrap="nowrap">
                        <Button size="xs" onClick={() => void saveEdit(e)}>
                          {t('count.saveEdit')}
                        </Button>
                        <Button size="xs" variant="subtle" onClick={() => setEditing(null)}>
                          {t('count.cancelEdit')}
                        </Button>
                      </Group>
                    ) : (
                      <Button
                        size="xs"
                        variant="default"
                        onClick={() => {
                          setEditError(null);
                          setEditing({ id: e.id, text: e.quantity });
                        }}
                      >
                        {t('count.edit')}
                      </Button>
                    ))}
                  {e.unknownItem && canRegister && (
                    <Button size="xs" variant="light" onClick={() => setRegistering(e.barcode)}>
                      {t('pending.register')}
                    </Button>
                  )}
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      )}
      <Link to="/tasks/$id/scans" params={{ id }} search={parseScansSearch({})}>
        {t('count.toLog')}
      </Link>
    </Stack>
  );
};
