import { scanEventSchema } from '@inventory/shared';
import {
  Alert,
  Button,
  Group,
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
const KEEP = 10;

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
    const key = `${code}|${qty}`;
    const eventId = pending.current?.key === key ? pending.current.id : crypto.randomUUID();
    const parsed = scanEventSchema.safeParse({
      id: eventId,
      kind: 'count',
      barcode: code,
      quantity: qty,
      scannedAt: new Date().toISOString(),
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
      const entry: Entry = {
        id: res.id,
        barcode: code,
        quantity: qty,
        status: res.status === 'duplicate' ? 'duplicate' : 'created',
        unknownItem: res.unknownItem === true,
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
                <Table.Td dir="ltr">{e.barcode}</Table.Td>
                <Table.Td dir="ltr">{e.quantity}</Table.Td>
                <Table.Td>
                  {e.status === 'duplicate'
                    ? t('count.duplicate')
                    : e.unknownItem
                      ? t('count.unknown')
                      : t('count.saved')}
                </Table.Td>
                <Table.Td>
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
