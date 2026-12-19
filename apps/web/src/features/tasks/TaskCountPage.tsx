import {
  FILE_MAX_BYTES,
  evaluateQuantity,
  isQuantityExpression,
  normalizeBarcode,
  scanEventSchema,
} from '@inventory/shared';
import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Chip,
  Drawer,
  Group,
  Image,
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
import {
  discardFailed,
  enqueueCount,
  failureStatus,
  loadCountQueue,
  markFailed,
  markSent,
  nextDue,
  payloadOf,
  queueStats,
  retryFailed,
  saveCountQueue,
  wakePending,
} from './count-queue';
import type { CountQueue, CountQueuePayload } from './count-queue';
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
type Mode = 'quick' | 'confirm' | 'plusOne';
// لقطة إرسال واحد عند ضغط Enter: تُعالج بالتسلسل في طابور، فمسحة أثناء بطء الشبكة لا تُفقد ولا تتضاعف،
// وكل لقطة بالكمية/الوضع/الموقع الظاهر لحظة مسحها.
// One submit's snapshot at Enter: processed serially in a queue, so a scan during a slow network is
// neither lost nor doubled, and each snapshot carries the quantity/mode/location shown when it was scanned.
interface SubmitSnapshot {
  code: string;
  quantityText: string;
  mode: Mode;
  damagedMode: boolean;
  damagePhoto: File | null;
  locationId: string | null;
  locationCode: string | null;
  card: Lookup | null;
  unitId: string;
  armed: string | null;
  // عدّاد تعديلات حقل الباركود: يميّز مسحة متماثلة مقصودة (كتابة جديدة) من ازدواج Enter لنفس الإدخال.
  // Barcode-field edit counter: tells an intended identical rescan (fresh typing) from a doubled Enter on one entry.
  editSeq: number;
}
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
  LOCATION_OUT_OF_SCOPE: 'count.errLocationOutOfScope',
  INVALID_UNIT: 'count.errGeneric',
  INVALID_LOCATION: 'count.errGeneric',
  INVALID_PHOTO: 'count.errDamagePhoto',
  IDEMPOTENCY_KEY_REUSED: 'count.errGeneric',
  NOT_FOUND: 'scans.errNotAssigned',
  TASK_NOT_RUNNING: 'scans.errNotRunning',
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
  const [error, setErrorState] = useState<string | null>(null);
  const errorRef = useRef<string | null>(null);
  const setError = (v: string | null) => {
    errorRef.current = v;
    setErrorState(v);
  };
  // عدد الإرسالات في الطابور (جارٍ + منتظر). Number of submits in the queue (running + waiting).
  const [pendingCount, setPendingCount] = useState(0);
  const busy = pendingCount > 0;
  // طابور القراءات الدائم (انقطاع قصير): معلّقة/فاشلة محفوظة في المتصفح حتى تصل الخادم.
  // The durable readings queue (brief drop): pending/failed readings kept in the browser until they reach the server.
  const [queueOps, setQueueOps] = useState<CountQueue>(() => loadCountQueue(id));
  const [queueSending, setQueueSending] = useState(false);
  const queueOpsRef = useRef<CountQueue>(queueOps);
  const flushingRef = useRef(false);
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
  const captureInputRef = useRef<HTMLInputElement>(null);
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const [damagePhotoUrl, setDamagePhotoUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!damagePhoto) {
      setDamagePhotoUrl(null);
      return;
    }
    const url = URL.createObjectURL(damagePhoto);
    setDamagePhotoUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [damagePhoto]);
  const uploadedPhotos = useRef(new Map<File, string>());
  const [registering, setRegistering] = useState<{
    barcode: string;
    quantity?: string;
    locationId?: string | null;
  } | null>(null);
  const [registered, setRegistered] = useState<string | null>(null);
  const barcodeRef = useRef<HTMLInputElement>(null);
  const qtyRef = useRef<HTMLInputElement>(null);
  // وضع المحطة: سريع (كل مسح بالكمية الحالية)، بتأكيد الكمية (مسح ثم كمية ثم Enter)، أو +1 (كل مسح بكمية 1 مقفلة).
  // Station mode: quick (every scan with the current quantity), confirm (scan, quantity, Enter), or +1 (every scan with a locked quantity of 1).
  const [mode, setMode] = useState<Mode>(() => {
    const saved = readPref('inventory.count.mode', 'quick');
    return saved === 'confirm' || saved === 'plusOne' ? saved : 'quick';
  });
  const [sound, setSound] = useState<boolean>(() => readPref('inventory.count.sound', '1') !== '0');
  // مفاتيح تبسيط الواجهة لكل جهاز: إخفاء التالف/الكاميرا واهتزاز منفصل عن الصوت.
  // Per-device simplification switches: hide damaged/camera, vibration apart from sound.
  const [hideDamaged, setHideDamaged] = useState(
    () => readPref('inventory.count.hideDamaged', '0') === '1',
  );
  const [hideCamera, setHideCamera] = useState(
    () => readPref('inventory.count.hideCamera', '0') === '1',
  );
  const [vibration, setVibration] = useState(
    () => readPref('inventory.count.vibration', '1') !== '0',
  );
  const [sheetEntry, setSheetEntry] = useState<Entry | null>(null);
  const [card, setCard] = useState<Lookup | null>(null);
  // الباركود الذي أُكّد بحثه في وضع التأكيد: لا حفظ قبل أن يراه المستخدم. The barcode whose card was shown in confirm mode: no save before the user sees it.
  const [armed, setArmed] = useState<string | null>(null);
  const [unitId, setUnitId] = useState<string>('');
  const [deleting, setDeleting] = useState<string | null>(null);
  const audio = useRef<AudioContext | null>(null);
  // بحث يدوي عن صنف حين يتعذر قراءة الباركود. Manual item search for when the barcode cannot be read.
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraPanel, setCameraPanel] = useState(false);
  const [entryFilter, setEntryFilter] = useState<'all' | 'unknown' | 'matched' | 'damaged'>('all');
  // مسح متتابع بالكاميرا: للسريع و+1 فقط لأن وضع التأكيد يحتاج إدخال الكمية. Continuous camera scanning: quick and +1 only, since confirm mode needs the quantity typed.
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
  // طابور الإرسال المتسلسل ومفاتيح الإرسالات الجارية/المنتظرة لكبح ازدواج Enter لنفس الإدخال فقط.
  // The serial submit queue and the keys of running/waiting submits, to suppress only a doubled Enter on one entry.
  const queueRef = useRef<Promise<void>>(Promise.resolve());
  const inFlightRef = useRef(new Set<string>());
  const pendingCountRef = useRef(0);
  const editSeqRef = useRef(0);
  // باركودات مجهولة سُجّلت في هذه الجلسة لتنبيه تكرارها. Unknown barcodes saved this session, to warn on a repeat.
  const sessionUnknownRef = useRef(new Map<string, number>());
  // آخر حالة للحقول/النوافذ: لقطة الطابور تقارن بها قبل المسح أو سرقة التركيز.
  // Latest field/window state: a queued snapshot compares against it before clearing anything or taking focus.
  const latestRef = useRef({
    barcode: '',
    quantity: '1',
    armed: null as string | null,
    damagePhoto: null as File | null,
    editing: false,
    searchOpen: false,
    cameraOpen: false,
    registering: false,
  });
  latestRef.current = {
    barcode,
    quantity,
    armed,
    damagePhoto,
    editing: editing !== null,
    searchOpen,
    cameraOpen,
    registering: registering !== null,
  };
  // التركيز يعود لحقل المسح بعد كل قراءة، دون سرقته أثناء تعديل صف أو بحث/نافذة مفتوحة.
  // Focus returns to the scan field after every read, without stealing it during a row edit or an open search/window.
  const focusBarcode = () => {
    const ui = latestRef.current;
    if (ui.editing || ui.searchOpen || ui.cameraOpen || ui.registering) return;
    barcodeRef.current?.focus();
  };
  const focusQuantity = () => {
    const ui = latestRef.current;
    if (ui.editing || ui.searchOpen || ui.cameraOpen || ui.registering) return;
    qtyRef.current?.focus();
    qtyRef.current?.select();
  };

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
    if (vibration) {
      try {
        navigator.vibrate?.(tone === 'success' ? 40 : tone === 'warning' ? [60, 40, 60] : 200);
      } catch {
        /* لا اهتزاز: لا يؤثر على العدّ. No vibration: never affects counting. */
      }
    }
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
    const next: Mode = m === 'confirm' ? 'confirm' : m === 'plusOne' ? 'plusOne' : 'quick';
    setMode(next);
    setArmed(null);
    writePref('inventory.count.mode', next);
    // التالف لا يجتمع مع +1: بدء +1 يطفئه ويرمي صورته. Damaged never combines with +1: starting +1 turns it off and drops its photo.
    if (next === 'plusOne') {
      setDamagedMode(false);
      setDamagePhoto(null);
    }
    barcodeRef.current?.focus();
  };
  const toggleSound = (on: boolean) => {
    setSound(on);
    writePref('inventory.count.sound', on ? '1' : '0');
  };
  const toggleHideDamaged = (on: boolean) => {
    setHideDamaged(on);
    writePref('inventory.count.hideDamaged', on ? '1' : '0');
    if (on) {
      setDamagedMode(false);
      setDamagePhoto(null);
      if (entryFilter === 'damaged') setEntryFilter('all');
    }
  };
  const toggleHideCamera = (on: boolean) => {
    setHideCamera(on);
    writePref('inventory.count.hideCamera', on ? '1' : '0');
    if (on) {
      setCameraPanel(false);
      setCameraOpen(false);
    }
  };
  const toggleVibration = (on: boolean) => {
    setVibration(on);
    writePref('inventory.count.vibration', on ? '1' : '0');
  };
  // بحث الباركود؛ الفشل (شبكة أو صلاحية) = لا بطاقة ولا يمنع التسجيل. Barcode lookup; a failure (network/permission) means no card and never blocks saving.
  // نتيجة البحث مميَّزة: فشل شبكة (لا اتصال) غير خطأ خادم (403/404/500) غير صنف مجهول.
  // Lookup result is discriminated: a network failure is not a server error is not an unknown item.
  const lookup = async (
    code: string,
  ): Promise<{ info: Lookup | null; failure: 'offline' | 'server' | null }> => {
    try {
      const info = (await api.get<Lookup>(`/tasks/${id}/lookup/${encodeURIComponent(code)}`)).data;
      setCard((prev) => {
        // مسح باركود تعبئة يختار وحدته تلقائياً؛ غيره يصفّر الاختيار عند تغيّر الصنف.
        // Scanning a pack barcode auto-selects its unit; otherwise a new item clears the choice.
        if (info.matchedUnit) setUnitId(info.matchedUnit.id);
        else if (prev?.item?.id !== info.item?.id) setUnitId('');
        return info;
      });
      return { info, failure: null };
    } catch (e) {
      setCard(null);
      // ApiError يعني أن الخادم ردّ؛ غيره فشل شبكة فعلي. An ApiError means the server answered; anything else is a real network failure.
      return { info: null, failure: e instanceof ApiError ? 'server' : 'offline' };
    }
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

  // حفظ الطابور بعد كل تغيير: إعادة التحميل في أي لحظة تستأنف من هنا.
  // Persist the queue after every change: a reload at any moment resumes from here.
  const persistQueue = (next: CountQueue): boolean => {
    queueOpsRef.current = next;
    setQueueOps(next);
    return saveCountQueue(id, next);
  };

  // نجاح إرسال قراءة من الطابور (فورياً أو بعد انقطاع): بطاقة النتيجة وسجل الجلسة كما في الإرسال المباشر.
  // A queued reading reached the server (at once or after a drop): outcome card and session log as with a direct send.
  const applyQueuedSuccess = (payload: CountQueuePayload, res: ScanResult) => {
    const { meta } = payload;
    const code = meta.barcode;
    const qty = meta.quantity;
    const unknownItem = res.unknownItem === true;
    const name = !unknownItem && res.status !== 'duplicate' ? meta.name : null;
    const unitLabel = meta.unitName
      ? ` ${meta.unitName}`
      : meta.baseUnit
        ? ` ${meta.baseUnit}`
        : '';
    const prevUnknown = sessionUnknownRef.current.get(code) ?? 0;
    const isRepeat =
      res.status === 'created' &&
      !meta.damaged &&
      meta.mode !== 'plusOne' &&
      (unknownItem ? prevUnknown > 0 : meta.name !== null && meta.mineEntries > 0);
    const outcomeNext: Outcome =
      res.status === 'duplicate'
        ? { tone: 'warning', title: code, detail: t('count.resultDuplicate') }
        : unknownItem
          ? {
              tone: isRepeat ? 'warning' : 'error',
              title: t('count.resultUnknown'),
              detail: isRepeat ? t('count.resultRepeatUnknown', { count: prevUnknown }) : code,
            }
          : isRepeat && meta.name && meta.baseUnit
            ? {
                tone: 'warning',
                title: name ?? code,
                detail: t('count.resultRepeat', {
                  prev: formatQty(meta.mineBaseQuantity),
                  added: `${formatQty(qty)}${unitLabel}`,
                  total: formatQty(Number(meta.mineBaseQuantity) + toBase(qty, meta.unitFactor)),
                  unit: meta.baseUnit,
                }),
              }
            : {
                tone: meta.damaged ? 'warning' : 'success',
                title: name ?? code,
                detail: t(meta.damaged ? 'count.resultDamaged' : 'count.resultSaved', {
                  qty: `${formatQty(qty)}${unitLabel}`,
                }),
              };
    setOutcome(outcomeNext);
    beep(outcomeNext.tone);
    if (res.status === 'created' && unknownItem && !meta.damaged)
      sessionUnknownRef.current.set(code, prevUnknown + 1);
    if (res.status !== 'duplicate' && meta.name && !meta.damaged) {
      setCard((prev) =>
        prev && prev.barcode === code && prev.found
          ? {
              ...prev,
              mine: {
                entries: prev.mine.entries + 1,
                baseQuantity: String(
                  Math.round(
                    (Number(prev.mine.baseQuantity) + toBase(qty, meta.unitFactor)) * 1000,
                  ) / 1000,
                ),
              },
            }
          : prev,
      );
    }
    const entry: Entry = {
      id: res.id,
      barcode: code,
      unitId: meta.unitId,
      unitName: meta.unitName,
      locationId: meta.locationId,
      locationCode: meta.locationCode,
      name,
      quantity: qty,
      status: res.status === 'duplicate' ? 'duplicate' : 'created',
      unknownItem,
      damaged: meta.damaged,
    };
    setEntries((prev) => [entry, ...prev].slice(0, KEEP));
    if (res.status !== 'duplicate' && !meta.damaged)
      setLog((prev) => [...prev, { id: res.id, key: meta.itemId ?? `bc:${code}` }]);
  };

  // تفريغ الطابور بالتسلسل: الأقدم أولاً، والشبكة المقطوعة توقف الباقي، والدائم يُركَن فاشلاً.
  // Drain the queue serially: oldest first, a dead network stops the rest, permanent failures park as failed.
  const flushQueue = async (): Promise<void> => {
    if (flushingRef.current) return;
    flushingRef.current = true;
    setQueueSending(true);
    try {
      for (;;) {
        const op = nextDue(queueOpsRef.current, Date.now());
        if (!op) break;
        const payload = payloadOf(op);
        try {
          const r = await api.post<ScanResult[]>(`/tasks/${id}/scans`, {
            events: [payload.event],
          });
          const res = r.data[0];
          if (!res || res.status === 'rejected') {
            persistQueue(
              markFailed(
                queueOpsRef.current,
                op.id,
                { status: 422, message: res?.code ?? 'REJECTED' },
                Date.now(),
              ),
            );
            setOutcome({
              tone: 'error',
              title: payload.meta.barcode,
              detail: t(REJECT_ERRORS[res?.code ?? ''] ?? 'count.queueFailedHint'),
            });
            beep('error');
            continue;
          }
          persistQueue(markSent(queueOpsRef.current, op.id));
          applyQueuedSuccess(payload, res);
        } catch (e) {
          const status = e instanceof ApiError ? e.status : 0;
          const code = e instanceof ApiError ? e.code : 'NETWORK';
          persistQueue(
            markFailed(
              queueOpsRef.current,
              op.id,
              { status: failureStatus(status), message: code },
              Date.now(),
            ),
          );
          // الشبكة مقطوعة: الباقي ينتظر عودتها. Offline: the rest waits for connectivity.
          if (status === 0) break;
        }
      }
    } finally {
      flushingRef.current = false;
      setQueueSending(false);
    }
  };
  const flushRef = useRef(flushQueue);
  flushRef.current = flushQueue;

  // الاستئناف: عند فتح الشاشة، وعند عودة الاتصال، ودورياً لما حان موعد إعادة محاولته.
  // Resume: on opening the screen, when connectivity returns, and periodically for due retries.
  useEffect(() => {
    void flushRef.current();
    const onOnline = () => {
      persistQueue(wakePending(queueOpsRef.current, Date.now()));
      void flushRef.current();
      // بحث بطاقة فشل لانقطاع: يُعاد إرسال النموذج تلقائياً عند عودة الاتصال.
      // A card lookup that failed offline resubmits itself when connectivity returns.
      if (errorRef.current === 'count.errConfirmOffline' && latestRef.current.barcode !== '')
        formRef.current?.requestSubmit();
    };
    window.addEventListener('online', onOnline);
    const h = setInterval(() => void flushRef.current(), 3000);
    return () => {
      window.removeEventListener('online', onOnline);
      clearInterval(h);
    };
  }, [id]);

  // تحذير قبل إغلاق التبويب وفي الطابور قراءات لم تصل بعد (وإن كانت محفوظة محلياً).
  // Warn before closing the tab while readings are still undelivered (even though locally saved).
  useEffect(() => {
    if (queueOps.length === 0) return;
    const warn = (ev: BeforeUnloadEvent) => ev.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [queueOps.length]);

  // معالجة لقطة إرسال واحدة داخل الطابور: بحث، ثم حفظ أو وقوف عند البطاقة في وضع التأكيد.
  // Processing one queued submit snapshot: lookup, then save, or stop at the card in confirm mode.
  const processSubmit = async (snap: SubmitSnapshot): Promise<void> => {
    const code = snap.code;
    // الكمية رقم أو معادلة بسيطة (4*24+6*12)؛ غير الصالح يبقى نصاً فيرفضه المخطط. في +1 الكمية 1 مقفلة.
    // The quantity is a number or a simple expression (4*24+6*12); invalid text stays as is so the schema rejects it. In +1 the quantity is a locked 1.
    const qty =
      snap.mode === 'plusOne'
        ? '1'
        : (evaluateQuantity(snap.quantityText) ?? snap.quantityText.trim());
    // عند الفشل يعود الباركود للحقل إن كان فارغاً (لإعادة المحاولة) دون مسح ما كُتب أثناء الانتظار، ويعود التركيز لحقل المسح.
    // On failure the barcode returns to the field if it is empty (for a retry) without wiping what was typed while waiting, and focus returns to the scan field.
    const fail = (errorKey: string, focusQty = false) => {
      if (latestRef.current.barcode === '' && code !== '') {
        latestRef.current.barcode = code;
        setBarcode(code);
      }
      setError(errorKey);
      beep('error');
      if (focusQty) focusQuantity();
      else focusBarcode();
    };
    setError(null);
    if (snap.damagedMode && !snap.damagePhoto) {
      fail('count.errDamagePhoto');
      return;
    }
    // الخطوة 1: بطاقة الصنف. في وضع التأكيد يقف عندها حتى يؤكّد المستخدم الكمية.
    // Step 1: the item card. In confirm mode it stops here until the user confirms the quantity.
    let info: Lookup | null = snap.card?.barcode === code ? snap.card : null;
    let lookupFailure: 'offline' | 'server' | null = null;
    if (code && /^\S+$/u.test(code) && (snap.mode !== 'confirm' || snap.armed !== code)) {
      ({ info, failure: lookupFailure } = await lookup(code));
      if (info?.restricted || info?.outOfScope) {
        fail(info.restricted ? 'scans.errRecount' : 'count.errOutOfScope');
        return;
      }
      if (snap.mode === 'confirm' && info) {
        setArmed(code);
        setError(null);
        // الحقل أُفرغ عند الإدراج في الطابور؛ نعيد الباركود إن لم يُكتب غيره، ثم التركيز للكمية محددة.
        // The field was cleared on enqueue; restore the barcode if nothing else was typed, then focus the selected quantity.
        if (latestRef.current.barcode === '') {
          latestRef.current.barcode = code;
          setBarcode(code);
          focusQuantity();
        } else if (latestRef.current.barcode === code) {
          focusQuantity();
        }
        return;
      }
    }
    // التأكيد بلا بطاقة (انقطاع أثناء البحث) لا يُحفظ أعمى: يعود الباركود حتى يرى العدّاد الصنف.
    // Confirm mode with no card (a drop during lookup) never saves blind: the barcode returns until the counter sees the item.
    if (snap.mode === 'confirm' && snap.armed !== code && code && /^\S+$/u.test(code) && !info) {
      // الرسالة بحسب السبب الحقيقي، لا «لا اتصال» لكل فشل. The message follows the real cause, not "offline" for every failure.
      fail(lookupFailure === 'server' ? 'count.errLookupServer' : 'count.errConfirmOffline');
      return;
    }
    const snapUnit = snap.card?.item?.units.find((u) => u.id === snap.unitId) ?? null;
    // في السريع/+1 يفوز باركود التعبئة الممسوح؛ في التأكيد يبقى اختيار العدّاد الصريح بعد البطاقة.
    // In quick/+1 the scanned pack barcode wins; in confirm mode the counter's explicit choice after the card stands.
    const unitFor =
      snap.mode !== 'confirm'
        ? (info?.matchedUnit ?? (snap.card?.barcode === code ? snapUnit : null))
        : snap.card?.barcode === code
          ? snapUnit
          : (info?.matchedUnit ?? null);
    const base = {
      id: crypto.randomUUID(),
      barcode: code,
      quantity: qty,
      scannedAt: new Date().toISOString(),
      ...(snap.locationId ? { locationId: snap.locationId } : {}),
      ...(unitFor ? { unitId: unitFor.id } : {}),
    };
    // التالف: تُرفع الصورة أولاً ثم يُبنى الحدث بمعرّفها؛ الصورة غير المرفوعة لا تُحفظ في الطابور
    // (ملف لا يعيش في localStorage) فيعود الباركود للحقل عند فشل الرفع.
    // Damaged: the photo uploads first, then the event carries its id; an unuploaded photo cannot
    // live in the queue (a File does not survive localStorage), so an upload failure restores the barcode.
    let photoFileId: string | undefined;
    if (snap.damagedMode && snap.damagePhoto) {
      if (snap.damagePhoto.size > FILE_MAX_BYTES) {
        fail('count.errDamagePhotoSize');
        return;
      }
      photoFileId = uploadedPhotos.current.get(snap.damagePhoto);
      if (!photoFileId) {
        try {
          const up = await api.upload<{ id: string }>(
            '/files?purpose=damage_photo',
            snap.damagePhoto,
          );
          photoFileId = up.data.id;
          uploadedPhotos.current.set(snap.damagePhoto, photoFileId);
        } catch (e) {
          fail(
            e instanceof ApiError
              ? errorKey(e, {
                  TASK_NOT_RUNNING: 'scans.errNotRunning',
                  NOT_FOUND: 'scans.errNotAssigned',
                })
              : 'count.errGeneric',
          );
          return;
        }
      }
    }
    const draft = snap.damagedMode
      ? scanEventSchema.safeParse({ ...base, kind: 'damaged', photoFileId })
      : scanEventSchema.safeParse({ ...base, kind: 'count' });
    if (!draft.success) {
      const badBarcode = !(code && /^\S+$/u.test(code));
      fail(badBarcode ? 'count.errBarcode' : 'count.errQuantity', !badBarcode);
      return;
    }
    // كتابة قبل الإرسال: القراءة تدخل الطابور الدائم أولاً ثم يُفرَّغ فوراً إن أمكن،
    // فلا انقطاع ولا إعادة تحميل يفقدها، والمسح التالي يستمر أثناء الانتظار.
    // Write-ahead: the reading enters the durable queue first, then drains at once if possible,
    // so neither a drop nor a reload loses it, and scanning continues while it waits.
    const payload: CountQueuePayload = {
      event: draft.data,
      meta: {
        barcode: code,
        quantity: qty,
        unitId: unitFor?.id ?? null,
        unitName: unitFor?.name ?? null,
        unitFactor: unitFor?.factor ?? null,
        locationId: snap.locationId,
        locationCode: snap.locationCode,
        damaged: snap.damagedMode,
        name: info?.found ? (info.item?.name ?? null) : null,
        itemId: info?.found ? (info.item?.id ?? null) : null,
        baseUnit: info?.item?.baseUnit ?? null,
        mineEntries: info?.mine.entries ?? 0,
        mineBaseQuantity: info?.mine.baseQuantity ?? '0',
        mode: snap.mode,
      },
    };
    const durable = persistQueue(enqueueCount(queueOpsRef.current, payload, Date.now()));
    if (latestRef.current.armed === code) setArmed(null);
    if (snap.damagePhoto && latestRef.current.damagePhoto === snap.damagePhoto)
      setDamagePhoto(null);
    await flushQueue();
    const op = queueOpsRef.current.find((q) => q.id === payload.event.id);
    if (!op) {
      // وصلت: بطاقة النتيجة عُرضت في التفريغ، والكمية تعود 1 إن لم تتغير أثناء الانتظار.
      // Delivered: the outcome card was shown by the drain, and the quantity resets if unchanged while waiting.
      if (latestRef.current.quantity === snap.quantityText) {
        latestRef.current.quantity = '1';
        setQuantity('1');
      }
      focusBarcode();
      return;
    }
    if (op.status === 'failed') {
      // رفض دائم: يظهر في لوحة الفاشلة للتصرف، ولا يدور في إعادة محاولة.
      // A permanent refusal: shown in the failed panel for action, never retried in a loop.
      setError(REJECT_ERRORS[op.lastError ?? ''] ?? 'count.queueFailedHint');
      focusBarcode();
      return;
    }
    setOutcome({
      tone: 'warning',
      title: code,
      detail: t(durable ? 'count.resultQueued' : 'count.resultQueuedMemory'),
    });
    beep('warning');
    focusBarcode();
  };

  // إدراج لقطة في الطابور المتسلسل. الحقل يُفرغ فوراً لتستقبل المسحة التالية أثناء الانتظار؛
  // Enter فارغ أثناء الانشغال (ازدواج Enter بعد الإفراغ) يُتجاهل، وازدواج Enter لنفس الإدخال يُكبح بمفتاح اللقطة،
  // أما مسحة متماثلة مقصودة فكتابتها جديدة (editSeq مختلف) فتمرّ دائماً.
  // Enqueue a snapshot in the serial queue. The field clears at once so the next scan can land while waiting;
  // an empty Enter while busy (a doubled Enter after the clear) is ignored, and a doubled Enter on one entry is
  // suppressed by the snapshot key, while an intended identical rescan is fresh typing (a new editSeq) and always passes.
  const enqueue = (snap: SubmitSnapshot): boolean => {
    if (snap.code === '' && pendingCountRef.current > 0) return false;
    const phase = snap.mode === 'confirm' && snap.armed !== snap.code ? 'lookup' : 'save';
    const dedupeKey = `${phase}|${snap.editSeq}|${snap.code}|${snap.quantityText}|${snap.mode}|${snap.damagedMode ? 'D' : 'C'}`;
    if (inFlightRef.current.has(dedupeKey)) return false;
    inFlightRef.current.add(dedupeKey);
    if (latestRef.current.barcode !== '') {
      latestRef.current.barcode = '';
      setBarcode('');
    }
    pendingCountRef.current += 1;
    setPendingCount(pendingCountRef.current);
    queueRef.current = queueRef.current.then(async () => {
      try {
        await processSubmit(snap);
      } catch {
        // processSubmit يعالج أخطاءه؛ هذا حارس أخير كي لا يتوقف الطابور. processSubmit handles its errors; this is a last guard so the queue never stalls.
        setError('count.errGeneric');
        beep('error');
        focusBarcode();
      } finally {
        inFlightRef.current.delete(dedupeKey);
        pendingCountRef.current -= 1;
        setPendingCount(pendingCountRef.current);
      }
    });
    return true;
  };

  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    const code = normalizeBarcode(barcode);
    if (code !== barcode) {
      latestRef.current.barcode = code;
      setBarcode(code);
    }
    enqueue({
      code,
      quantityText: mode === 'plusOne' ? '1' : quantity,
      mode,
      damagedMode: mode === 'plusOne' ? false : damagedMode,
      damagePhoto: mode === 'plusOne' ? null : damagePhoto,
      locationId,
      locationCode: locationCodeOf(locationId),
      card,
      unitId,
      armed,
      editSeq: editSeqRef.current,
    });
  };

  // اختيار صنف من البحث اليدوي: في +1 يُضاف 1 فوراً كالمسح؛ في غيره تظهر بطاقته ثم تُؤكَّد الكمية قبل الحفظ.
  // Picking an item from manual search: in +1 it adds 1 at once like a scan; otherwise its card shows, then the quantity is confirmed before saving.
  const pickHit = async (barcodeOfHit: string) => {
    setSearchOpen(false);
    setSearchText('');
    editSeqRef.current += 1;
    latestRef.current.barcode = barcodeOfHit;
    setBarcode(barcodeOfHit);
    setError(null);
    if (mode === 'plusOne') {
      enqueue({
        code: barcodeOfHit,
        quantityText: '1',
        mode,
        damagedMode: false,
        damagePhoto: null,
        locationId,
        locationCode: locationCodeOf(locationId),
        card,
        unitId,
        armed: null,
        editSeq: editSeqRef.current,
      });
      barcodeRef.current?.focus();
      return;
    }
    const { info, failure } = await lookup(barcodeOfHit);
    if (failure) {
      setError(failure === 'server' ? 'count.errLookupServer' : 'count.errConfirmOffline');
      beep('error');
      focusBarcode();
      return;
    }
    if (info?.restricted || info?.outOfScope) {
      setError(info.restricted ? 'scans.errRecount' : 'count.errOutOfScope');
      beep('error');
      focusBarcode();
      return;
    }
    if (info?.found) setArmed(barcodeOfHit);
    focusQuantity();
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
      if (entry.unknownItem && !entry.damaged) {
        const left = (sessionUnknownRef.current.get(entry.barcode) ?? 1) - 1;
        if (left > 0) sessionUnknownRef.current.set(entry.barcode, left);
        else sessionUnknownRef.current.delete(entry.barcode);
      }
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
  // ملخص سريع وتصفية القائمة بنمط تطبيقات الجرد الميدانية، من إدخالات الجلسة فقط فلا دفتري ولا فرق.
  // Quick summary and list filtering in the field-stocktake pattern, from session entries only: no book qty, no variance.
  const summary = {
    lines: entries.length,
    total: entries.filter((e) => !e.damaged).reduce((a, e) => a + Number(e.quantity || 0), 0),
    damaged: entries.filter((e) => e.damaged).reduce((a, e) => a + Number(e.quantity || 0), 0),
    unknown: entries.filter((e) => e.unknownItem && !e.damaged).length,
    matched: entries.filter((e) => !e.unknownItem && !e.damaged).length,
    damagedLines: entries.filter((e) => e.damaged).length,
  };
  const visibleEntries = entries.filter((e) =>
    entryFilter === 'all'
      ? true
      : entryFilter === 'unknown'
        ? e.unknownItem && !e.damaged
        : entryFilter === 'damaged'
          ? e.damaged
          : !e.unknownItem && !e.damaged,
  );
  const undoable = entries.find((e) => e.status === 'created');

  // اختصارات: Esc يمسح الإدخال الحالي، F2 للكمية، Ctrl+Z يحذف آخر عدّة (ما لم يكن المستخدم يكتب نصاً).
  // Shortcuts: Esc clears the current entry, F2 jumps to the quantity, Ctrl+Z deletes the last entry (unless the user is typing text).
  const keys = useRef<(ev: KeyboardEvent) => void>(() => undefined);
  keys.current = (ev) => {
    if (!running) return;
    // لا اختصارات ولا سرقة تركيز أثناء بحث/نافذة مفتوحة. No shortcuts or focus stealing while a search/window is open.
    if (searchOpen || cameraOpen || registering) return;
    if (ev.key === 'Escape') {
      latestRef.current.barcode = '';
      latestRef.current.quantity = '1';
      setBarcode('');
      setQuantity('1');
      setCard(null);
      setArmed(null);
      setError(null);
      barcodeRef.current?.focus();
    } else if (ev.key === 'F2') {
      ev.preventDefault();
      // الكمية مقفلة في +1 فلا معنى للقفز إليها. The quantity is locked in +1, so there is nothing to jump to.
      if (mode === 'plusOne') barcodeRef.current?.focus();
      else focusQuantity();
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
      <Paper p="lg" radius="lg" className="count-hero">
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
      {queueOps.length > 0 && (
        <Paper
          withBorder
          p="md"
          radius="md"
          aria-label={t('count.queueTitle')}
          style={{
            borderColor:
              queueStats(queueOps).failed > 0
                ? 'var(--mantine-color-red-filled)'
                : 'var(--mantine-color-orange-filled)',
          }}
        >
          <Stack gap="xs">
            <Group justify="space-between" wrap="wrap">
              <Text fw={700}>
                {t('count.queueStatus', {
                  pending: queueStats(queueOps).pending,
                  failed: queueStats(queueOps).failed,
                })}
                {queueSending ? ` · ${t('count.queueSending')}` : ''}
              </Text>
              <Group gap="xs">
                <Button
                  size="sm"
                  variant="light"
                  loading={queueSending}
                  onClick={() => {
                    persistQueue(wakePending(queueOpsRef.current, Date.now()));
                    void flushQueue();
                  }}
                >
                  {t('count.queueSendNow')}
                </Button>
                {queueStats(queueOps).failed > 0 && (
                  <Button
                    size="sm"
                    variant="light"
                    color="red"
                    onClick={() => {
                      persistQueue(retryFailed(queueOpsRef.current, Date.now()));
                      void flushQueue();
                    }}
                  >
                    {t('count.queueRetryFailed')}
                  </Button>
                )}
              </Group>
            </Group>
            <Text size="sm">{t('count.queueHint')}</Text>
            {queueOps
              .filter((q) => q.status === 'failed')
              .map((q) => (
                <Group key={q.id} justify="space-between" wrap="nowrap">
                  <Text size="sm" dir="auto">
                    {`${payloadOf(q).meta.barcode} × ${formatQty(payloadOf(q).meta.quantity)} · ${t(REJECT_ERRORS[q.lastError ?? ''] ?? 'count.queueFailedHint')}`}
                  </Text>
                  <Button
                    size="sm"
                    variant="subtle"
                    color="red"
                    onClick={() => persistQueue(discardFailed(queueOpsRef.current, q.id))}
                  >
                    {t('count.queueDiscard')}
                  </Button>
                </Group>
              ))}
          </Stack>
        </Paper>
      )}
      <Paper withBorder p="md" radius="lg" shadow="xs">
        <Stack gap="sm">
          <Group justify="space-between" wrap="wrap">
            <Group gap="lg">
              <Text fw={700}>{`${t('count.summaryLines')}: ${summary.lines}`}</Text>
              <Text
                fw={700}
              >{`${t('count.summaryTotal')}: ${formatQty(String(summary.total))}`}</Text>
              {!hideDamaged && (
                <Text
                  fw={700}
                  c="red"
                >{`${t('count.summaryDamaged')}: ${formatQty(String(summary.damaged))}`}</Text>
              )}
            </Group>
            {!hideCamera && (
              <Button
                size="md"
                variant={cameraPanel ? 'filled' : 'default'}
                disabled={!running}
                onClick={() => setCameraPanel((v) => !v)}
              >
                {cameraPanel ? t('count.cameraHide') : t('count.cameraPanel')}
              </Button>
            )}
          </Group>
          {!hideCamera && cameraPanel && (
            <CameraScanner
              continuous={mode !== 'confirm'}
              onDetect={(code) => {
                editSeqRef.current += 1;
                const clean = normalizeBarcode(code);
                latestRef.current.barcode = clean;
                setBarcode(clean);
                setScanned(clean);
              }}
            />
          )}
        </Stack>
      </Paper>
      <Paper withBorder p="md" radius="md" shadow="xs">
        <Stack>
          <Group justify="space-between" align="flex-end">
            <SegmentedControl
              size="lg"
              aria-label={t('count.mode')}
              value={mode}
              onChange={pickMode}
              disabled={!running}
              data={[
                { value: 'quick', label: t('count.modeQuick') },
                { value: 'confirm', label: t('count.modeConfirm') },
                { value: 'plusOne', label: t('count.modePlusOne') },
              ]}
            />
            <Group gap="md" wrap="wrap">
              <Switch
                label={t('count.sound')}
                checked={sound}
                onChange={(e) => toggleSound(e.currentTarget.checked)}
              />
              <Switch
                label={t('count.vibration')}
                checked={vibration}
                onChange={(e) => toggleVibration(e.currentTarget.checked)}
              />
              <Switch
                label={t('count.hideDamaged')}
                checked={hideDamaged}
                onChange={(e) => toggleHideDamaged(e.currentTarget.checked)}
              />
              <Switch
                label={t('count.hideCamera')}
                checked={hideCamera}
                onChange={(e) => toggleHideCamera(e.currentTarget.checked)}
              />
            </Group>
          </Group>
          <Text size="sm" c="dimmed">
            {mode === 'quick'
              ? t('count.modeQuickHint')
              : mode === 'confirm'
                ? t('count.modeConfirmHint')
                : t('count.modePlusOneHint')}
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
          <form ref={formRef} onSubmit={submit} noValidate>
            <Group align="flex-end">
              <TextInput
                className="scan-field"
                size="xl"
                ref={barcodeRef}
                label={t('count.barcode')}
                placeholder={t('count.readyToScan')}
                description={t('count.barcodeHint')}
                value={barcode}
                onChange={(e) => {
                  editSeqRef.current += 1;
                  latestRef.current.barcode = e.currentTarget.value;
                  setBarcode(e.currentTarget.value);
                }}
                disabled={!running}
                autoComplete="off"
                dir="ltr"
                style={{ flex: 1, minWidth: 220 }}
              />
              {/* لا loading هنا: تعطيل زر الإرسال يمنع إرسال Enter الضمني أثناء انتظار الطابور. No loading here: a disabled submit button blocks implicit Enter submission while the queue waits. */}
              <Button type="submit" size="xl" aria-busy={busy} disabled={!running}>
                {t('count.add')}
              </Button>
              {!hideCamera && (
                <Button
                  variant="default"
                  size="xl"
                  disabled={!running}
                  onClick={() => setCameraOpen(true)}
                >
                  {t('count.camera.open')}
                </Button>
              )}
              <Button
                variant="default"
                size="xl"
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
                  disabled={!running || mode === 'plusOne'}
                  onClick={() => setQuantity((q) => stepQty(q, -1))}
                >
                  −
                </ActionIcon>
                <TextInput
                  className="qty-field"
                  size="lg"
                  ref={qtyRef}
                  label={t('count.quantity')}
                  value={mode === 'plusOne' ? '1' : quantity}
                  onChange={(e) => {
                    latestRef.current.quantity = e.currentTarget.value;
                    setQuantity(e.currentTarget.value);
                  }}
                  description={
                    mode === 'plusOne'
                      ? t('count.plusOneQtyHint')
                      : isQuantityExpression(quantity)
                        ? evaluateQuantity(quantity) !== null
                          ? t('count.exprResult', { value: formatQty(evaluateQuantity(quantity)!) })
                          : t('count.exprInvalid')
                        : undefined
                  }
                  disabled={!running || mode === 'plusOne'}
                  inputMode="text"
                  w={150}
                  dir="ltr"
                />
                <ActionIcon
                  variant="default"
                  size="lg"
                  aria-label={t('count.plus')}
                  disabled={!running || mode === 'plusOne'}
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
            {!hideDamaged && (
              <Stack gap="xs" mt="sm">
                <Switch
                  label={t('count.damaged')}
                  description={
                    mode === 'plusOne'
                      ? t('count.damagedPlusOneHint')
                      : canUpload
                        ? t('count.damagedHint')
                        : t('count.damagedNoUpload')
                  }
                  checked={damagedMode && mode !== 'plusOne'}
                  disabled={!running || !canUpload || mode === 'plusOne'}
                  color="orange"
                  onChange={(e) => {
                    setDamagedMode(e.currentTarget.checked);
                    setDamagePhoto(null);
                  }}
                />
                {damagedMode && mode !== 'plusOne' && (
                  <>
                    <Alert color="orange" role="status">
                      {t('count.damagedActive')}
                    </Alert>
                    <Stack gap="xs">
                      <Text fw={600} size="sm">
                        {t('count.damagePhoto')}
                      </Text>
                      <Text size="sm" c="dimmed">
                        {t('count.damagePhotoHint')}
                      </Text>
                      {/* زر التقاط يفتح الكاميرا مباشرة، وزر رفع من الجهاز؛ المعاينة تؤكد الصورة قبل الحفظ.
                        A capture button opens the camera directly, an upload button picks from the device; the preview confirms the photo before saving. */}
                      <input
                        ref={captureInputRef}
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        capture="environment"
                        hidden
                        aria-label={t('count.damagePhotoCapture')}
                        onChange={(e) => {
                          setDamagePhoto(e.currentTarget.files?.[0] ?? null);
                          e.currentTarget.value = '';
                        }}
                      />
                      <input
                        ref={uploadInputRef}
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        hidden
                        aria-label={t('count.damagePhotoUpload')}
                        onChange={(e) => {
                          setDamagePhoto(e.currentTarget.files?.[0] ?? null);
                          e.currentTarget.value = '';
                        }}
                      />
                      <Group gap="sm">
                        <Button
                          type="button"
                          size="lg"
                          color="orange"
                          onClick={() => captureInputRef.current?.click()}
                        >
                          {damagePhoto
                            ? t('count.damagePhotoRetake')
                            : t('count.damagePhotoCapture')}
                        </Button>
                        <Button
                          type="button"
                          size="lg"
                          variant="default"
                          onClick={() => uploadInputRef.current?.click()}
                        >
                          {t('count.damagePhotoUpload')}
                        </Button>
                        {damagePhoto && (
                          <Button
                            type="button"
                            size="lg"
                            variant="subtle"
                            color="red"
                            onClick={() => setDamagePhoto(null)}
                          >
                            {t('count.damagePhotoRemove')}
                          </Button>
                        )}
                      </Group>
                      {damagePhoto && damagePhotoUrl && (
                        <Image
                          src={damagePhotoUrl}
                          alt={t('count.damagePhoto')}
                          maw={320}
                          radius="md"
                        />
                      )}
                    </Stack>
                  </>
                )}
              </Stack>
            )}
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
              {/* في التأكيد يظهر تنبيه التكرار قبل الحفظ؛ لا يمنع الإضافة. In confirm mode the repeat warning shows before saving; it never blocks the addition. */}
              {mode === 'confirm' && card.mine.entries > 0 && (
                <Text size="sm" c="orange" fw={600}>
                  {t('count.cardRepeat', {
                    qty: formatQty(card.mine.baseQuantity),
                    unit: card.item.baseUnit,
                    entries: card.mine.entries,
                  })}
                </Text>
              )}
              {chosenUnit && (
                <Text size="sm">
                  {t('count.unitEquivalent', {
                    qty: formatQty(mode === 'plusOne' ? '1' : quantity || '0'),
                    unit: chosenUnit.name,
                    base: formatQty(toBase(mode === 'plusOne' ? '1' : quantity, chosenUnit.factor)),
                    baseUnit: card.item.baseUnit,
                  })}
                </Text>
              )}
            </Stack>
          ) : (
            <Stack gap={2}>
              <Group justify="space-between" wrap="nowrap">
                <Text c="red" fw={600}>
                  {t('count.cardUnknown', { barcode: card.barcode })}
                </Text>
                {canRegister && (
                  <Button
                    size="sm"
                    variant="light"
                    onClick={() =>
                      setRegistering({
                        barcode: card.barcode,
                        quantity:
                          mode === 'plusOne'
                            ? '1'
                            : (evaluateQuantity(quantity) ?? quantity.trim()),
                        locationId,
                      })
                    }
                  >
                    {t('pending.register')}
                  </Button>
                )}
              </Group>
              {mode === 'confirm' && (sessionUnknownRef.current.get(card.barcode) ?? 0) > 0 && (
                <Text size="sm" c="orange" fw={600}>
                  {t('count.resultRepeatUnknown', {
                    count: sessionUnknownRef.current.get(card.barcode),
                  })}
                </Text>
              )}
            </Stack>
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
        returnFocus={false}
        onClose={() => {
          setCameraOpen(false);
          barcodeRef.current?.focus();
        }}
        title={t('count.camera.open')}
        size="sm"
      >
        {cameraOpen && (
          <Stack>
            {mode !== 'confirm' && (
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
              continuous={mode !== 'confirm' && continuousCam}
              onDetect={(code) => {
                if (!(mode !== 'confirm' && continuousCam)) setCameraOpen(false);
                editSeqRef.current += 1;
                latestRef.current.barcode = code;
                setBarcode(code);
                setScanned(code);
              }}
            />
            {mode !== 'confirm' && continuousCam && (
              <Text role="status" fw={600} dir="auto">
                {outcome ? `${outcome.title} · ${outcome.detail}` : t('count.camera.aim')}
              </Text>
            )}
            {mode !== 'confirm' && continuousCam && (
              <Text size="sm" c="dimmed">
                {t('count.sessionEntries', { count: stats.entries })}
              </Text>
            )}
          </Stack>
        )}
      </Modal>
      <Modal
        opened={searchOpen}
        returnFocus={false}
        onClose={() => {
          setSearchOpen(false);
          barcodeRef.current?.focus();
        }}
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
                    <Text span size="sm" c="dimmed" dir="ltr">
                      {[h.sku, h.barcode].filter(Boolean).join(' · ')}
                    </Text>
                  </Button>
                </li>
              ))}
            </Stack>
          )}
        </Stack>
      </Modal>
      {!hideDamaged && running && mode !== 'plusOne' && canUpload && (
        <Button
          size="xl"
          radius="xl"
          color="orange"
          aria-pressed={damagedMode}
          style={{
            position: 'fixed',
            insetInlineEnd: 16,
            bottom: 84,
            zIndex: 200,
            boxShadow: 'var(--mantine-shadow-lg)',
          }}
          onClick={() => {
            setDamagedMode((v) => !v);
            setDamagePhoto(null);
            barcodeRef.current?.focus();
          }}
        >
          {t('count.damagedLabel')}
        </Button>
      )}
      {registered && (
        <Alert color="green">{t('pending.registered', { barcode: registered })}</Alert>
      )}
      {registering && (
        <RegisterUnknownModal
          barcode={registering.barcode}
          taskId={id}
          locationId={registering.locationId}
          quantity={registering.quantity}
          onClose={() => setRegistering(null)}
          onDone={() => {
            setRegistered(registering.barcode);
            setRegistering(null);
          }}
        />
      )}
      {error && (
        <Alert color="red" role="alert">
          {t(error)}
        </Alert>
      )}
      <Text size="sm" c="dimmed">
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
          size="sm"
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
      <Group gap="xs" role="group" aria-label={t('count.filterAll')}>
        {(
          [
            ['all', t('count.filterAll'), summary.lines],
            ['unknown', t('count.filterUnknown'), summary.unknown],
            ['matched', t('count.filterMatched'), summary.matched],
            ['damaged', t('count.filterDamaged'), summary.damagedLines],
          ] as const
        )
          .filter(([value]) => !hideDamaged || value !== 'damaged')
          .map(([value, label, count]) => (
            <Chip
              key={value}
              size="lg"
              checked={entryFilter === value}
              onChange={() => setEntryFilter(value)}
            >
              {`${label} (${count})`}
            </Chip>
          ))}
      </Group>
      {visibleEntries.length === 0 ? (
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
              {visibleEntries.map((e) => (
                <Table.Tr
                  key={e.id}
                  onClick={() => {
                    if (editing?.id === e.id || deleting === e.id) return;
                    setSheetEntry(e);
                    setEditing(e.damaged ? null : { id: e.id, text: e.quantity });
                    setDeleting(null);
                    setEditError(null);
                  }}
                  style={{ cursor: 'pointer' }}
                >
                  <Table.Td dir="ltr">
                    {e.name ? (
                      <>
                        <Text span fw={600} dir="auto">
                          {e.name}
                        </Text>
                        <Text c="dimmed" size="sm">
                          {e.barcode}
                        </Text>
                      </>
                    ) : (
                      e.barcode
                    )}
                    {e.locationCode && (
                      <Text c="dimmed" size="sm" dir="auto">
                        {`${t('count.location')}: ${e.locationCode}`}
                      </Text>
                    )}
                  </Table.Td>
                  <Table.Td dir="ltr" onClick={(ev) => ev.stopPropagation()}>
                    {editing?.id === e.id && sheetEntry?.id !== e.id ? (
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
                  <Table.Td onClick={(ev) => ev.stopPropagation()}>
                    {e.status !== 'duplicate' &&
                      !e.damaged &&
                      sheetEntry?.id !== e.id &&
                      (editing?.id === e.id ? (
                        <Group gap="xs" wrap="nowrap">
                          <Button size="sm" onClick={() => void saveEdit(e)}>
                            {t('count.saveEdit')}
                          </Button>
                          <Button
                            size="sm"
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
                          size="sm"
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
                          <Button size="sm" color="red" onClick={() => void voidEntry(e)}>
                            {t('count.confirmDelete')}
                          </Button>
                          <Button size="sm" variant="subtle" onClick={() => setDeleting(null)}>
                            {t('count.cancelEdit')}
                          </Button>
                        </Group>
                      ) : (
                        <Button
                          size="sm"
                          variant="subtle"
                          color="red"
                          mt={4}
                          onClick={() => setDeleting(e.id)}
                        >
                          {t('count.delete')}
                        </Button>
                      ))}
                    {e.unknownItem && canRegister && (
                      <Button
                        size="sm"
                        variant="light"
                        onClick={() =>
                          setRegistering({
                            barcode: e.barcode,
                            quantity: e.quantity,
                            locationId: e.locationId,
                          })
                        }
                      >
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
      <Drawer
        opened={sheetEntry !== null}
        onClose={() => {
          setSheetEntry(null);
          setEditing(null);
          barcodeRef.current?.focus();
        }}
        position="bottom"
        title={t('count.lineSheet')}
        aria-label={t('count.lineSheet')}
      >
        {sheetEntry && (
          <Stack>
            <Group justify="space-between" wrap="nowrap">
              <Stack gap={2}>
                <Text fw={800} dir="auto">
                  {sheetEntry.name ?? t('count.unknown')}
                </Text>
                <Text size="sm" c="dimmed" dir="ltr">
                  {sheetEntry.barcode}
                </Text>
              </Stack>
              <Badge
                variant="light"
                color={sheetEntry.damaged ? 'orange' : sheetEntry.unknownItem ? 'red' : 'teal'}
              >
                {sheetEntry.damaged
                  ? t('count.damagedLabel')
                  : sheetEntry.unknownItem
                    ? t('count.unknown')
                    : t('count.saved')}
              </Badge>
            </Group>
            {!sheetEntry.damaged &&
              sheetEntry.status !== 'duplicate' &&
              editing?.id === sheetEntry.id && (
                <Group align="flex-end" wrap="nowrap">
                  <TextInput
                    label={t('count.newQuantity')}
                    value={editing.text}
                    onChange={(ev) =>
                      setEditing({ id: sheetEntry.id, text: ev.currentTarget.value })
                    }
                    inputMode="decimal"
                    dir="ltr"
                    style={{ flex: 1 }}
                  />
                  <Button
                    size="lg"
                    onClick={() => {
                      void saveEdit(sheetEntry);
                      setSheetEntry(null);
                    }}
                  >
                    {t('count.saveEdit')}
                  </Button>
                </Group>
              )}
            {sheetEntry.damaged && (
              <Text c="dimmed" size="sm">
                {t('count.lineSheetDamagedHint')}
              </Text>
            )}
            <Group>
              {sheetEntry.unknownItem && canRegister && (
                <Button
                  variant="light"
                  onClick={() => {
                    setRegistering({
                      barcode: sheetEntry.barcode,
                      quantity: sheetEntry.quantity,
                      locationId: sheetEntry.locationId,
                    });
                    setSheetEntry(null);
                  }}
                >
                  {t('pending.register')}
                </Button>
              )}
              {sheetEntry.status !== 'duplicate' &&
                (deleting === sheetEntry.id ? (
                  <>
                    <Button
                      color="red"
                      onClick={() => {
                        void voidEntry(sheetEntry);
                        setSheetEntry(null);
                      }}
                    >
                      {t('count.confirmDelete')}
                    </Button>
                    <Button variant="subtle" onClick={() => setDeleting(null)}>
                      {t('count.cancelEdit')}
                    </Button>
                  </>
                ) : (
                  <Button variant="light" color="red" onClick={() => setDeleting(sheetEntry.id)}>
                    {t('count.delete')}
                  </Button>
                ))}
            </Group>
          </Stack>
        )}
      </Drawer>
      <Link to="/tasks/$id/scans" params={{ id }} search={parseScansSearch({})}>
        {t('count.toLog')}
      </Link>
    </Stack>
  );
};
