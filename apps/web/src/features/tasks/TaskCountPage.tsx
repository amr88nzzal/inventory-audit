import {
  FILE_MAX_BYTES,
  evaluateQuantity,
  isQuantityExpression,
  scanEventSchema,
} from '@inventory/shared';
import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  FileInput,
  Group,
  Modal,
  Paper,
  Select,
  SegmentedControl,
  Skeleton,
  Stack,
  Switch,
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
import { CameraScanner } from './CameraScanner';
import { parseScansSearch } from './TaskScansPage';
import { formatQty, sessionStats, stepQty, toBase } from './count-utils';
import type { SessionEntry } from './count-utils';
import type { Task } from './types';

interface ScanResult {
  id: string;
  status: 'created' | 'duplicate' | 'rejected';
  code?: string;
  unknownItem?: boolean;
}
// بطاقة الصنف من بحث الباركود قبل الحفظ. The item card from the pre-save barcode lookup.
interface Lookup {
  barcode: string;
  found: boolean;
  item: {
    id: string;
    name: string;
    sku: string | null;
    baseUnit: string;
    units: { id: string; name: string; factor: string; barcode: string | null }[];
  } | null;
  // وحدة التعبئة المطابقة لباركود المسح، مختارة سلفاً. The pack unit matching the scanned barcode, preselected.
  matchedUnit?: { id: string; name: string; factor: string; barcode: string } | null;
  mine: { entries: number; baseQuantity: string };
  restricted: boolean;
  outOfScope?: boolean;
}
type Mode = 'quick' | 'confirm';
interface Entry {
  id: string;
  barcode: string;
  // الوحدة المختارة (إن لم تكن الأساس) لتبقى عند تعديل الكمية. The chosen unit (when not the base), kept when the quantity is edited.
  unitId: string | null;
  unitName: string | null;
  // موقع الإدخال: للعرض ولإبقائه عند تعديل الكمية. The entry's location: shown, and kept when the quantity is edited.
  locationId: string | null;
  locationCode: string | null;
  // اسم الصنف إن عُرف (بحث بعد التسجيل، لا يمنعه). The item name if known (a lookup after saving, never blocking it).
  name: string | null;
  quantity: string;
  status: 'created' | 'duplicate';
  unknownItem: boolean;
  // سجل تالف: لا يُعدَّل بل يُحذف فقط. A damaged record: it is deleted, never edited.
  damaged: boolean;
}
// رفض الخادم لحدث العدّ بحسب رمزه. The server's refusal of a count event, by code.
const REJECT_ERRORS: Record<string, string> = {
  RECOUNT_RESTRICTED: 'scans.errRecount',
  ITEM_OUT_OF_SCOPE: 'count.errOutOfScope',
  INVALID_UNIT: 'count.errGeneric',
  INVALID_LOCATION: 'count.errGeneric',
  INVALID_PHOTO: 'count.errDamagePhoto',
  IDEMPOTENCY_KEY_REUSED: 'count.errGeneric',
};
// آخر 6 إدخالات تكفي للتأكد دون إطالة الصفحة. The last 6 entries are enough to double-check without a long page.
const KEEP = 6;
// تفضيلات المحطة تُحفظ في المتصفح؛ فشل التخزين لا يمنع العمل. Station preferences live in the browser; a storage failure never blocks work.
const readPref = (key: string, fallback: string): string => {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
};
const writePref = (key: string, value: string): void => {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* التخزين غير متاح. Storage unavailable. */
  }
};
// صوت النتيجة: نغمة قصيرة لكل حالة بلا ملفات صوت؛ يتجاهل المتصفح الذي لا يدعمها.
// Result sound: a short tone per outcome with no audio files; silently skipped where unsupported.
const TONES: Record<Tone, { freq: number[]; ms: number }> = {
  success: { freq: [880], ms: 110 },
  warning: { freq: [520, 520], ms: 120 },
  error: { freq: [200], ms: 320 },
};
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
  // سجل الجلسة كاملاً (لا يُقصّ مثل قائمة آخر الإدخالات) لعدّادات الأداء. The full session log (not trimmed like the recent list) for the stats.
  const [log, setLog] = useState<SessionEntry[]>([]);
  const sessionStart = useRef(Date.now());
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const h = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(h);
  }, []);
  // الموقع الحالي (اختياري): يُحفظ لكل مهمة في المتصفح. The current location (optional): remembered per task in the browser.
  const [locationId, setLocationId] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  // تعديل كمية إدخال: معرّفه والنص الجديد. Editing an entry's quantity: its id and the new text.
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const canRegister = usePermission('inventory.pending_item.create');
  const canUpload = usePermission('inventory.file.upload');
  // وضع التالف: كل إدخال يحتاج صورته الخاصة، وتُمسح بعد الحفظ. Damaged mode: each entry needs its own photo, cleared after saving.
  const [damagedMode, setDamagedMode] = useState(false);
  const [damagePhoto, setDamagePhoto] = useState<File | null>(null);
  const uploadedPhotos = useRef(new Map<File, string>());
  const [registering, setRegistering] = useState<string | null>(null);
  const [registered, setRegistered] = useState<string | null>(null);
  const barcodeRef = useRef<HTMLInputElement>(null);
  const qtyRef = useRef<HTMLInputElement>(null);
  // وضع المحطة: سريع (كل مسح يُسجَّل فوراً بالكمية الحالية) أو بتأكيد الكمية (مسح ثم كمية ثم Enter).
  // Station mode: quick (every scan saves at once with the current quantity) or confirm (scan, quantity, Enter).
  const [mode, setMode] = useState<Mode>(() =>
    readPref('inventory.count.mode', 'quick') === 'confirm' ? 'confirm' : 'quick',
  );
  const [sound, setSound] = useState<boolean>(() => readPref('inventory.count.sound', '1') !== '0');
  const [card, setCard] = useState<Lookup | null>(null);
  // الباركود الذي أُكّد بحثه في وضع التأكيد: لا حفظ قبل أن يراه المستخدم. The barcode whose card was shown in confirm mode: no save before the user sees it.
  const [armed, setArmed] = useState<string | null>(null);
  const [unitId, setUnitId] = useState<string>('');
  const [deleting, setDeleting] = useState<string | null>(null);
  const audio = useRef<AudioContext | null>(null);
  // بحث يدوي عن صنف حين يتعذر قراءة الباركود. Manual item search for when the barcode cannot be read.
  const [cameraOpen, setCameraOpen] = useState(false);
  // مسح متتابع بالكاميرا: للوضع السريع فقط لأن وضع التأكيد يحتاج إدخال الكمية. Continuous camera scanning: quick mode only, since confirm mode needs the quantity typed.
  const [continuousCam, setContinuousCam] = useState(
    () => readPref('inventory.count.camContinuous', 'off') === 'on',
  );
  const [scanned, setScanned] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchText, setSearchText] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  useEffect(() => {
    const h = setTimeout(() => setSearchTerm(searchText.trim()), 250);
    return () => clearTimeout(h);
  }, [searchText]);
  const hits = useQuery({
    queryKey: ['count-search', id, searchTerm],
    enabled: searchOpen && searchTerm.length >= 2,
    queryFn: async () =>
      (
        await api.get<
          { id: string; barcode: string; sku: string | null; name: string; baseUnit: string }[]
        >(`/tasks/${id}/item-search?q=${encodeURIComponent(searchTerm)}`)
      ).data,
    retry: false,
  });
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

  const beep = (tone: Tone) => {
    if (!sound) return;
    try {
      const Ctx =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return;
      audio.current ??= new Ctx();
      const ctx = audio.current;
      const { freq, ms } = TONES[tone];
      freq.forEach((f, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.frequency.value = f;
        gain.gain.value = 0.15;
        osc.connect(gain);
        gain.connect(ctx.destination);
        const at = ctx.currentTime + (i * ms * 1.6) / 1000;
        osc.start(at);
        osc.stop(at + ms / 1000);
      });
    } catch {
      /* لا صوت: لا يؤثر على العدّ. No sound: never affects counting. */
    }
  };
  const pickMode = (m: string) => {
    const next: Mode = m === 'confirm' ? 'confirm' : 'quick';
    setMode(next);
    setArmed(null);
    writePref('inventory.count.mode', next);
  };
  const toggleSound = (on: boolean) => {
    setSound(on);
    writePref('inventory.count.sound', on ? '1' : '0');
  };
  // بحث الباركود؛ الفشل (شبكة أو صلاحية) = لا بطاقة ولا يمنع التسجيل. Barcode lookup; a failure (network/permission) means no card and never blocks saving.
  const lookup = async (code: string): Promise<Lookup | null> => {
    try {
      const info = (await api.get<Lookup>(`/tasks/${id}/lookup/${encodeURIComponent(code)}`)).data;
      setCard((prev) => {
        // مسح باركود تعبئة يختار وحدته تلقائياً؛ غيره يصفّر الاختيار عند تغيّر الصنف.
        // Scanning a pack barcode auto-selects its unit; otherwise a new item clears the choice.
        if (info.matchedUnit) setUnitId(info.matchedUnit.id);
        else if (prev?.item?.id !== info.item?.id) setUnitId('');
        return info;
      });
      return info;
    } catch {
      setCard(null);
      return null;
    }
  };
  // اختيار صنف من البحث: تظهر بطاقته ثم تُؤكَّد الكمية قبل الحفظ في الوضعين.
  // Picking an item from the search: its card shows, then the quantity is confirmed before saving, in both modes.
  const pickHit = async (barcodeOfHit: string) => {
    setSearchOpen(false);
    setSearchText('');
    setBarcode(barcodeOfHit);
    setError(null);
    const info = await lookup(barcodeOfHit);
    if (info?.restricted || info?.outOfScope) {
      setError(info.restricted ? 'scans.errRecount' : 'count.errOutOfScope');
      beep('error');
      return;
    }
    if (info?.found) setArmed(barcodeOfHit);
    qtyRef.current?.focus();
    qtyRef.current?.select();
  };
  // رمز التقطته الكاميرا: يُملأ الحقل ثم يُرسَل النموذج كأن قارئاً خارجياً مسحه.
  // A code captured by the camera: fill the field, then submit as if an external scanner read it.
  useEffect(() => {
    if (scanned !== null && barcode === scanned) {
      setScanned(null);
      formRef.current?.requestSubmit();
    }
  }, [scanned, barcode]);
  const chosenUnit = card?.item?.units.find((u) => u.id === unitId) ?? null;

  const running = task.data?.status === 'in_progress';
  // التركيز الأولي لتجهيز القارئ للمسح الفوري. Initial focus so a scanner can fire at once.
  useEffect(() => {
    if (running) barcodeRef.current?.focus();
  }, [running]);

  const submit = async (ev: FormEvent) => {
    ev.preventDefault();
    if (busy) return;
    const code = barcode.trim();
    // الكمية رقم أو معادلة بسيطة (4*24+6*12)؛ غير الصالح يبقى نصاً فيرفضه المخطط. The quantity is a number or a simple expression (4*24+6*12); invalid text stays as is so the schema rejects it.
    const qty = evaluateQuantity(quantity) ?? quantity.trim();
    if (damagedMode && !damagePhoto) {
      setError('count.errDamagePhoto');
      beep('error');
      return;
    }
    // الخطوة 1: بطاقة الصنف. في وضع التأكيد يقف عندها حتى يؤكّد المستخدم الكمية.
    // Step 1: the item card. In confirm mode it stops here until the user confirms the quantity.
    let info: Lookup | null = card?.barcode === code ? card : null;
    if (code && /^\S+$/u.test(code) && (mode === 'quick' || armed !== code)) {
      info = await lookup(code);
      if (info?.restricted || info?.outOfScope) {
        setError(info.restricted ? 'scans.errRecount' : 'count.errOutOfScope');
        beep('error');
        return;
      }
      if (mode === 'confirm' && info) {
        setArmed(code);
        setError(null);
        qtyRef.current?.focus();
        qtyRef.current?.select();
        return;
      }
    }
    // في السريع يفوز باركود التعبئة الممسوح؛ في التأكيد يبقى اختيار العدّاد الصريح بعد البطاقة.
    // In quick mode the scanned pack barcode wins; in confirm mode the counter's explicit choice after the card stands.
    const unitFor =
      mode === 'quick'
        ? (info?.matchedUnit ?? (card?.barcode === code ? chosenUnit : null))
        : card?.barcode === code
          ? chosenUnit
          : (info?.matchedUnit ?? null);
    const key = `${damagedMode ? 'D' : 'C'}|${code}|${qty}|${locationId ?? ''}|${unitFor?.id ?? ''}`;
    const eventId = pending.current?.key === key ? pending.current.id : crypto.randomUUID();
    const base = {
      id: eventId,
      barcode: code,
      quantity: qty,
      scannedAt: new Date().toISOString(),
      ...(locationId ? { locationId } : {}),
      ...(unitFor ? { unitId: unitFor.id } : {}),
    };
    // التالف: تُرفع الصورة أولاً (مرة واحدة حتى لو أُعيدت المحاولة) ثم يُبنى الحدث بمعرّفها.
    // Damaged: the photo is uploaded first (once even across retries), then the event is built with its id.
    let photoFileId: string | undefined;
    if (damagedMode && damagePhoto) {
      if (damagePhoto.size > FILE_MAX_BYTES) {
        setError('count.errDamagePhotoSize');
        beep('error');
        return;
      }
      photoFileId = uploadedPhotos.current.get(damagePhoto);
    }
    const draft = damagedMode
      ? scanEventSchema.safeParse({
          ...base,
          kind: 'damaged',
          photoFileId: photoFileId ?? crypto.randomUUID(),
        })
      : scanEventSchema.safeParse({ ...base, kind: 'count' });
    if (!draft.success) {
      setError(code && /^\S+$/u.test(code) ? 'count.errQuantity' : 'count.errBarcode');
      beep('error');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      let event = draft.data;
      if (damagedMode && damagePhoto && event.kind === 'damaged' && !photoFileId) {
        const up = await api.upload<{ id: string }>('/files?purpose=damage_photo', damagePhoto);
        uploadedPhotos.current.set(damagePhoto, up.data.id);
        event = { ...event, photoFileId: up.data.id };
      }
      const r = await api.post<ScanResult[]>(`/tasks/${id}/scans`, { events: [event] });
      pending.current = null;
      const res = r.data[0];
      if (!res || res.status === 'rejected') {
        setError(REJECT_ERRORS[res?.code ?? ''] ?? 'count.errGeneric');
        beep('error');
        return;
      }
      const unknownItem = res.unknownItem === true;
      // الاسم من بطاقة البحث؛ فشل البحث لا يمسّ العدّ المسجَّل. The name comes from the lookup card; a failed lookup never touches the saved count.
      const name = !unknownItem && res.status !== 'duplicate' ? (info?.item?.name ?? null) : null;
      const unitLabel = unitFor ? ` ${unitFor.name}` : info?.item ? ` ${info.item.baseUnit}` : '';
      const outcomeNext: Outcome =
        res.status === 'duplicate'
          ? { tone: 'warning', title: code, detail: t('count.resultDuplicate') }
          : unknownItem
            ? { tone: 'error', title: t('count.resultUnknown'), detail: code }
            : {
                tone: damagedMode ? 'warning' : 'success',
                title: name ?? code,
                detail: t(damagedMode ? 'count.resultDamaged' : 'count.resultSaved', {
                  qty: `${formatQty(qty)}${unitLabel}`,
                }),
              };
      setOutcome(outcomeNext);
      beep(outcomeNext.tone);
      // ما عدّه المستخدم من الصنف بعد هذا الإدخال. What the user has counted of the item including this entry.
      if (res.status !== 'duplicate' && info?.found && !damagedMode)
        setCard({
          ...info,
          mine: {
            entries: info.mine.entries + 1,
            baseQuantity: String(
              Math.round(
                (Number(info.mine.baseQuantity) + toBase(qty, unitFor?.factor ?? null)) * 1000,
              ) / 1000,
            ),
          },
        });
      setArmed(null);
      const entry: Entry = {
        id: res.id,
        barcode: code,
        unitId: unitFor?.id ?? null,
        unitName: unitFor?.name ?? null,
        locationId,
        locationCode: locationCodeOf(locationId),
        name,
        quantity: qty,
        status: res.status === 'duplicate' ? 'duplicate' : 'created',
        unknownItem,
        damaged: damagedMode,
      };
      setEntries((prev) => [entry, ...prev].slice(0, KEEP));
      if (res.status !== 'duplicate' && !damagedMode)
        setLog((prev) => [...prev, { id: res.id, key: info?.item?.id ?? `bc:${code}` }]);
      setBarcode('');
      setQuantity('1');
      setDamagePhoto(null);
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
      beep('error');
    } finally {
      setBusy(false);
      barcodeRef.current?.focus();
    }
  };

  // تعديل الكمية: السجل للإضافة فقط، فنُبطل الإدخال القديم ونضيف عدّاً جديداً بالكمية الصحيحة في دفعة واحدة.
  // Quantity edit: the log is append-only, so void the old entry and add a new count with the right quantity in one batch.
  // استبدال كمية قراءة: إبطال القديمة وإضافة جديدة (الإضافة فقط). Replace a reading's quantity: void the old one and append a new one (append-only).
  const replaceQty = async (entry: Entry, raw: string) => {
    const text = evaluateQuantity(raw) ?? raw;
    const at = new Date().toISOString();
    const newId = crypto.randomUUID();
    const parsed = scanEventSchema.safeParse({
      id: newId,
      kind: 'count',
      barcode: entry.barcode,
      quantity: text,
      scannedAt: at,
      ...(entry.locationId ? { locationId: entry.locationId } : {}),
      ...(entry.unitId ? { unitId: entry.unitId } : {}),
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
      barcodeRef.current?.focus();
      if (card?.barcode === entry.barcode) void lookup(entry.barcode);
    } catch {
      setEditError('count.errEdit');
    }
  };

  // حذف عدّة: إبطال (السجل للإضافة فقط) ثم إزالتها من القائمة وتحديث ما عدّه المستخدم.
  // Deleting an entry: a void (the log is append-only), then drop it from the list and refresh what the user counted.
  const saveEdit = (entry: Entry) => (editing ? replaceQty(entry, editing.text.trim()) : undefined);
  // زرّا +/− بجانب القراءة: خطوة واحدة ولا تنزل الكمية عن الصفر. The +/− buttons beside a reading: one step, never down to zero.
  const adjust = (entry: Entry, delta: 1 | -1) => {
    const next = stepQty(entry.quantity, delta);
    if (!(Number(next) > 0)) {
      setEditError('count.errQuantity');
      return;
    }
    return replaceQty(entry, next);
  };
  const voidEntry = async (entry: Entry) => {
    setDeleting(null);
    barcodeRef.current?.focus();
    setEditError(null);
    try {
      const r = await api.post<ScanResult[]>(`/tasks/${id}/scans`, {
        events: [
          {
            id: crypto.randomUUID(),
            kind: 'void',
            voidsId: entry.id,
            scannedAt: new Date().toISOString(),
          },
        ],
      });
      if (r.data[0]?.status !== 'created') {
        setEditError('count.errDelete');
        beep('error');
        return;
      }
      setEntries((prev) => prev.filter((e) => e.id !== entry.id));
      setLog((prev) => prev.filter((e) => e.id !== entry.id));
      setOutcome({
        tone: 'warning',
        title: entry.name ?? entry.barcode,
        detail: t('count.resultDeleted'),
      });
      beep('warning');
      if (card?.barcode === entry.barcode) void lookup(entry.barcode);
    } catch {
      setEditError('count.errDelete');
      beep('error');
    }
  };
  const stats = sessionStats(log, sessionStart.current, now);
  const undoable = entries.find((e) => e.status === 'created');

  // اختصارات: Esc يمسح الإدخال الحالي، F2 للكمية، Ctrl+Z يحذف آخر عدّة (ما لم يكن المستخدم يكتب نصاً).
  // Shortcuts: Esc clears the current entry, F2 jumps to the quantity, Ctrl+Z deletes the last entry (unless the user is typing text).
  const keys = useRef<(ev: KeyboardEvent) => void>(() => undefined);
  keys.current = (ev) => {
    if (!running) return;
    if (ev.key === 'Escape') {
      setBarcode('');
      setQuantity('1');
      setCard(null);
      setArmed(null);
      setError(null);
      barcodeRef.current?.focus();
    } else if (ev.key === 'F2') {
      ev.preventDefault();
      qtyRef.current?.focus();
      qtyRef.current?.select();
    } else if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'z') {
      const el = ev.target as HTMLElement | null;
      const typing = el instanceof HTMLInputElement && el.value !== '' && el !== barcodeRef.current;
      if (typing || (el === barcodeRef.current && barcode !== '') || !undoable || busy) return;
      ev.preventDefault();
      void voidEntry(undoable);
    }
  };
  useEffect(() => {
    const fn = (ev: KeyboardEvent) => keys.current(ev);
    window.addEventListener('keydown', fn);
    return () => window.removeEventListener('keydown', fn);
  }, []);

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
      <Paper
        p="md"
        radius="md"
        style={{
          background: 'var(--mantine-primary-color-filled)',
          color: 'var(--mantine-color-white)',
        }}
      >
        <Group justify="space-between" align="flex-start">
          <Group gap="sm" align="flex-start" wrap="nowrap">
            <Badge variant="white" color="teal" size="lg" radius="sm" dir="ltr">
              {`#${k.taskNo}`}
            </Badge>
            <Stack gap={4}>
              <Title order={1} size="h3" c="white">
                {`${t('count.title')} — #${k.taskNo} ${k.title}`}
              </Title>
              {locationId && (
                <Badge variant="light" color="gray" radius="sm" style={{ alignSelf: 'flex-start' }}>
                  {`${t('count.location')}: ${locationOptions.find((o) => o.value === locationId)?.label ?? ''}`}
                </Badge>
              )}
            </Stack>
          </Group>
          <Link
            to="/tasks/$id"
            params={{ id }}
            style={{ color: 'var(--mantine-color-white)', fontWeight: 600 }}
          >
            {t('count.back')}
          </Link>
        </Group>
      </Paper>
      {!running && <Alert color="orange">{t('count.notRunning')}</Alert>}
      <Paper withBorder p="md" radius="md" shadow="xs">
        <Stack>
          <Group justify="space-between" align="flex-end">
            <SegmentedControl
              aria-label={t('count.mode')}
              value={mode}
              onChange={pickMode}
              disabled={!running}
              data={[
                { value: 'quick', label: t('count.modeQuick') },
                { value: 'confirm', label: t('count.modeConfirm') },
              ]}
            />
            <Switch
              label={t('count.sound')}
              checked={sound}
              onChange={(e) => toggleSound(e.currentTarget.checked)}
            />
          </Group>
          <Text size="sm" c="dimmed">
            {mode === 'quick' ? t('count.modeQuickHint') : t('count.modeConfirmHint')}
          </Text>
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
          <form ref={formRef} onSubmit={(e) => void submit(e)} noValidate>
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
                style={{ flex: 1, minWidth: 220 }}
              />
              <Button type="submit" loading={busy} disabled={!running}>
                {t('count.add')}
              </Button>
              <Button variant="default" disabled={!running} onClick={() => setCameraOpen(true)}>
                {t('count.camera.open')}
              </Button>
              <Button
                variant="default"
                disabled={!running}
                onClick={() => {
                  setSearchText('');
                  setSearchOpen(true);
                }}
              >
                {t('count.manualSearch')}
              </Button>
            </Group>
            <Group align="flex-end" mt="sm">
              <Group gap={4} align="flex-end" wrap="nowrap">
                <ActionIcon
                  variant="default"
                  size="lg"
                  aria-label={t('count.minus')}
                  disabled={!running}
                  onClick={() => setQuantity((q) => stepQty(q, -1))}
                >
                  −
                </ActionIcon>
                <TextInput
                  ref={qtyRef}
                  label={t('count.quantity')}
                  value={quantity}
                  onChange={(e) => setQuantity(e.currentTarget.value)}
                  description={
                    isQuantityExpression(quantity)
                      ? evaluateQuantity(quantity) !== null
                        ? t('count.exprResult', { value: formatQty(evaluateQuantity(quantity)!) })
                        : t('count.exprInvalid')
                      : undefined
                  }
                  disabled={!running}
                  inputMode="text"
                  w={150}
                  dir="ltr"
                />
                <ActionIcon
                  variant="default"
                  size="lg"
                  aria-label={t('count.plus')}
                  disabled={!running}
                  onClick={() => setQuantity((q) => stepQty(q, 1))}
                >
                  +
                </ActionIcon>
              </Group>
              {card?.found && card.item && card.item.units.length > 0 && (
                <Select
                  label={t('count.unit')}
                  w={170}
                  allowDeselect={false}
                  disabled={!running}
                  data={[
                    { value: '', label: card.item.baseUnit },
                    ...card.item.units.map((u) => ({
                      value: u.id,
                      label: `${u.name} (×${formatQty(u.factor)})`,
                    })),
                  ]}
                  value={unitId}
                  onChange={(v) => setUnitId(v ?? '')}
                />
              )}
            </Group>
            <Stack gap="xs" mt="sm">
              <Switch
                label={t('count.damaged')}
                description={canUpload ? t('count.damagedHint') : t('count.damagedNoUpload')}
                checked={damagedMode}
                disabled={!running || !canUpload}
                color="orange"
                onChange={(e) => {
                  setDamagedMode(e.currentTarget.checked);
                  setDamagePhoto(null);
                }}
              />
              {damagedMode && (
                <>
                  <Alert color="orange" role="status">
                    {t('count.damagedActive')}
                  </Alert>
                  <FileInput
                    label={t('count.damagePhoto')}
                    description={t('count.damagePhotoHint')}
                    accept="image/jpeg,image/png,image/webp"
                    capture="environment"
                    value={damagePhoto}
                    onChange={setDamagePhoto}
                    clearable
                    maw={420}
                    required
                  />
                </>
              )}
            </Stack>
          </form>
        </Stack>
      </Paper>
      {card && (
        <Paper withBorder p="sm" radius="md" aria-label={t('count.itemCard')} role="group">
          {card.found && card.item ? (
            <Stack gap={2}>
              <Group justify="space-between" wrap="nowrap">
                <Text fw={700} dir="auto">
                  {card.item.name}
                </Text>
                {card.mine.entries > 0 && (
                  <Badge variant="light" color="teal">
                    {t('count.itemMine', {
                      qty: formatQty(card.mine.baseQuantity),
                      unit: card.item.baseUnit,
                    })}
                  </Badge>
                )}
              </Group>
              <Text size="sm" c="dimmed" dir="auto">
                {[card.item.sku, card.barcode].filter(Boolean).join(' · ')}
              </Text>
              {card.matchedUnit && (
                <Badge variant="filled" color="orange" style={{ alignSelf: 'flex-start' }}>
                  {t('count.packUnit', {
                    unit: card.matchedUnit.name,
                    factor: formatQty(card.matchedUnit.factor),
                  })}
                </Badge>
              )}
              {chosenUnit && (
                <Text size="sm">
                  {t('count.unitEquivalent', {
                    qty: formatQty(quantity || '0'),
                    unit: chosenUnit.name,
                    base: formatQty(toBase(quantity, chosenUnit.factor)),
                    baseUnit: card.item.baseUnit,
                  })}
                </Text>
              )}
            </Stack>
          ) : (
            <Group justify="space-between" wrap="nowrap">
              <Text c="red" fw={600}>
                {t('count.cardUnknown', { barcode: card.barcode })}
              </Text>
              {canRegister && (
                <Button size="xs" variant="light" onClick={() => setRegistering(card.barcode)}>
                  {t('pending.register')}
                </Button>
              )}
            </Group>
          )}
        </Paper>
      )}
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
      <Modal
        opened={cameraOpen}
        onClose={() => setCameraOpen(false)}
        title={t('count.camera.open')}
        size="lg"
      >
        {cameraOpen && (
          <Stack>
            {mode === 'quick' && (
              <Switch
                label={t('count.camera.continuous')}
                description={t('count.camera.continuousHint')}
                checked={continuousCam}
                onChange={(e) => {
                  setContinuousCam(e.currentTarget.checked);
                  writePref(
                    'inventory.count.camContinuous',
                    e.currentTarget.checked ? 'on' : 'off',
                  );
                }}
              />
            )}
            <CameraScanner
              continuous={mode === 'quick' && continuousCam}
              onDetect={(code) => {
                if (!(mode === 'quick' && continuousCam)) setCameraOpen(false);
                setBarcode(code);
                setScanned(code);
              }}
            />
            {mode === 'quick' && continuousCam && (
              <Text role="status" fw={600} dir="auto">
                {outcome ? `${outcome.title} · ${outcome.detail}` : t('count.camera.aim')}
              </Text>
            )}
            {mode === 'quick' && continuousCam && (
              <Text size="sm" c="dimmed">
                {t('count.sessionEntries', { count: stats.entries })}
              </Text>
            )}
          </Stack>
        )}
      </Modal>
      <Modal
        opened={searchOpen}
        onClose={() => setSearchOpen(false)}
        title={t('count.manualSearch')}
        size="lg"
      >
        <Stack>
          <TextInput
            data-autofocus
            label={t('count.searchLabel')}
            description={t('count.searchHint')}
            value={searchText}
            onChange={(e) => setSearchText(e.currentTarget.value)}
            onKeyDown={(e) => {
              // Enter يختار أول نتيجة: بحث بمقاطع ثم Enter دون فأرة. Enter picks the first hit: type fragments, then Enter, no mouse.
              const first = hits.data?.[0];
              if (e.key === 'Enter' && first && searchTerm === searchText.trim()) {
                e.preventDefault();
                void pickHit(first.barcode);
              }
            }}
            autoComplete="off"
          />
          {searchTerm.length >= 2 && hits.isPending && <Skeleton height={60} />}
          {hits.isError && <Alert color="red">{t('count.errGeneric')}</Alert>}
          {hits.data && hits.data.length === 0 && <Text c="dimmed">{t('count.searchEmpty')}</Text>}
          {hits.data && hits.data.length > 0 && (
            <Stack
              gap="xs"
              component="ul"
              aria-label={t('count.searchResults')}
              style={{ listStyle: 'none', margin: 0, padding: 0 }}
            >
              {hits.data.map((h) => (
                <li key={h.id}>
                  <Button
                    fullWidth
                    variant="default"
                    justify="space-between"
                    onClick={() => void pickHit(h.barcode)}
                  >
                    <Text span dir="auto" fw={600}>
                      {h.name}
                    </Text>
                    <Text span size="xs" c="dimmed" dir="ltr">
                      {[h.sku, h.barcode].filter(Boolean).join(' · ')}
                    </Text>
                  </Button>
                </li>
              ))}
            </Stack>
          )}
        </Stack>
      </Modal>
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
      <Text size="xs" c="dimmed">
        {t('count.shortcuts')}
      </Text>
      <Group gap="lg" aria-label={t('count.session')} role="group">
        <Text size="sm">{t('count.sessionEntries', { count: stats.entries })}</Text>
        <Text size="sm">{t('count.sessionItems', { count: stats.items })}</Text>
        <Text size="sm" c="dimmed">
          {t('count.sessionTime', { count: stats.minutes })}
          {stats.perHour !== null && ` · ${t('count.sessionRate', { count: stats.perHour })}`}
        </Text>
      </Group>
      <Group justify="space-between" align="center">
        <Title order={2} size="h4">
          {t('count.recent')}
        </Title>
        <Button
          size="xs"
          variant="light"
          color="red"
          disabled={!undoable || busy}
          onClick={() => undoable && void voidEntry(undoable)}
        >
          {t('count.undoLast')}
        </Button>
      </Group>
      {editError && (
        <Alert color="red" role="alert">
          {t(editError)}
        </Alert>
      )}
      {entries.length === 0 ? (
        <Text c="dimmed">{t('count.none')}</Text>
      ) : (
        <Table.ScrollContainer minWidth={520}>
          <Table striped highlightOnHover>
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
                        // التركيز وتحديد الكمية السابقة فوراً ليكتب المستخدم الجديدة فوقها؛ Enter يحفظ وEsc يلغي.
                        // Focus and select the previous quantity at once so the new one is typed over it; Enter saves, Esc cancels.
                        ref={(el) => {
                          if (el && document.activeElement !== el) {
                            el.focus();
                            el.select();
                          }
                        }}
                        onKeyDown={(ev) => {
                          if (ev.key === 'Enter') {
                            ev.preventDefault();
                            void saveEdit(e);
                          } else if (ev.key === 'Escape') {
                            ev.stopPropagation();
                            setEditing(null);
                            barcodeRef.current?.focus();
                          }
                        }}
                        onChange={(ev) => setEditing({ id: e.id, text: ev.currentTarget.value })}
                        inputMode="decimal"
                        w={90}
                        dir="ltr"
                      />
                    ) : e.status !== 'duplicate' && !e.damaged ? (
                      <Group gap={4} wrap="nowrap" justify="flex-end">
                        <ActionIcon
                          size="sm"
                          variant="light"
                          color="red"
                          aria-label={t('count.entryMinus', { barcode: e.barcode })}
                          onClick={() => void adjust(e, -1)}
                        >
                          −
                        </ActionIcon>
                        <Text
                          span
                          fw={700}
                        >{`${formatQty(e.quantity)}${e.unitName ? ` ${e.unitName}` : ''}`}</Text>
                        <ActionIcon
                          size="sm"
                          variant="light"
                          color="teal"
                          aria-label={t('count.entryPlus', { barcode: e.barcode })}
                          onClick={() => void adjust(e, 1)}
                        >
                          +
                        </ActionIcon>
                      </Group>
                    ) : (
                      `${formatQty(e.quantity)}${e.unitName ? ` ${e.unitName}` : ''}`
                    )}
                  </Table.Td>
                  <Table.Td>
                    <Badge
                      variant="light"
                      color={
                        e.status === 'duplicate'
                          ? 'gray'
                          : e.damaged
                            ? 'orange'
                            : e.unknownItem
                              ? 'red'
                              : 'teal'
                      }
                    >
                      {e.status === 'duplicate'
                        ? t('count.duplicate')
                        : e.damaged
                          ? t('count.damagedLabel')
                          : e.unknownItem
                            ? t('count.unknown')
                            : t('count.saved')}
                    </Badge>
                  </Table.Td>
                  <Table.Td>
                    {e.status !== 'duplicate' &&
                      !e.damaged &&
                      (editing?.id === e.id ? (
                        <Group gap="xs" wrap="nowrap">
                          <Button size="xs" onClick={() => void saveEdit(e)}>
                            {t('count.saveEdit')}
                          </Button>
                          <Button
                            size="xs"
                            variant="subtle"
                            onClick={() => {
                              setEditing(null);
                              barcodeRef.current?.focus();
                            }}
                          >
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
                    {e.status !== 'duplicate' &&
                      editing?.id !== e.id &&
                      (deleting === e.id ? (
                        <Group gap="xs" wrap="nowrap" mt={4}>
                          <Button size="xs" color="red" onClick={() => void voidEntry(e)}>
                            {t('count.confirmDelete')}
                          </Button>
                          <Button size="xs" variant="subtle" onClick={() => setDeleting(null)}>
                            {t('count.cancelEdit')}
                          </Button>
                        </Group>
                      ) : (
                        <Button
                          size="xs"
                          variant="subtle"
                          color="red"
                          mt={4}
                          onClick={() => setDeleting(e.id)}
                        >
                          {t('count.delete')}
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
        </Table.ScrollContainer>
      )}
      <Link to="/tasks/$id/scans" params={{ id }} search={parseScansSearch({})}>
        {t('count.toLog')}
      </Link>
    </Stack>
  );
};
