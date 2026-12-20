import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  createScanFilter,
  evaluateQuantity,
  isQuantityExpression,
  normalizeBarcode,
} from '@inventory/shared';
import type { QueuedOp } from '@inventory/shared';
import { CameraView, useCameraPermissions } from 'expo-camera';
import * as Haptics from 'expo-haptics';
import * as SecureStore from 'expo-secure-store';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ComponentRef } from 'react';
import {
  AppState,
  I18nManager,
  SafeAreaView,
  Pressable,
  ScrollView,
  Share,
  Switch,
  StyleSheet,
  Text,
  TextInput,
  Vibration,
  View,
} from 'react-native';
import { createApiClient } from './src/api';
import type { Session } from './src/api';
import { playFeedback } from './src/feedback';
import {
  BARCODE_TYPES,
  DEFAULT_SETTINGS,
  SETTINGS_KEY,
  countingVisibility,
  parseSettings,
  saveSettings,
  toggleType,
  withLegacyCamera,
} from './src/settings';
import type { Settings } from './src/settings';
import type { FeedbackKind } from './src/feedback';
import { isPasswordChangeRequired, submitPasswordChange } from './src/password';
import { findRecount, loadMyRecounts } from './src/recounts';
import type { MyRecount } from './src/recounts';
import { lookupFeedback } from './src/scan';
import type { TaskLookup } from './src/scan';
import { IDLE_OUTCOME, outcomeFor, stepQty } from './src/scan-result';
import type { ScanOutcome } from './src/scan-result';
import {
  editQueuedQuantity,
  manualBarcode,
  pushRecent,
  removeQueuedScan,
  replaceRecent,
  replaceSentCount,
  setRecentName,
  undoLastScan,
  validEdit,
} from './src/recent-scans';
import type { RecentScan } from './src/recent-scans';
import { loadLocations, loadSavedLocation, locationLabel, saveLocation } from './src/locations';
import type { Loc } from './src/locations';
import { colors, toneColor } from './src/theme';
import { GuideScreen } from './src/guide-screen';
import { UnitsScreen } from './src/units-screen';
import { Btn, Card, Field, Notice, Screen } from './src/ui';
import { buildScanOp, NOTE_MAX, parseNote, parseQuantity, sendScanOp } from './src/scan-events';
import { linkBarcodeToItem, searchItems } from './src/item-search';
import type { ItemHit } from './src/item-search';
import { describeQueue } from './src/queue-view';
import { buildVoidEvent, describeMyCounts, loadMyCounts, voidMyCount } from './src/my-counts';
import type { MyCount } from './src/my-counts';
import { loadTaskReport, reportErrorMessage, rowLine, summaryLines } from './src/task-report';
import type { TaskReport } from './src/task-report';
import { downloadReport, shareErrorMessage, shareReport } from './src/report-share';
import type { ReportFileKind } from './src/report-share';
import { loadProgress } from './src/task-progress';
import type { Progress } from './src/task-progress';
import { submitDamaged } from './src/damaged';
import { submitUnknownItem } from './src/register-unknown';
import { decodeBase64 } from './src/base64';
import { makeUuid } from './src/uuid';
import type { Photo } from './src/register-unknown';
import {
  addToQueue,
  discardFailedOp,
  loadQueue,
  retryFailedOps,
  runQueue,
  wakePendingOps,
} from './src/sync';

// عنوان الخادم: إنتاج inv.amrodev.com افتراضيًا، ويُبدَّل وقت البناء بمتغير EXPO_PUBLIC_API_URL (انظر eas.json ودليل docs/mobile-app-ar.md).
// Server URL: production inv.amrodev.com by default, overridable at build time via EXPO_PUBLIC_API_URL (see eas.json and docs/mobile-app-ar.md).
const BASE_URL = process.env.EXPO_PUBLIC_API_URL ?? 'https://inv.amrodev.com';
const SESSION_KEY = 'inventory.session';
I18nManager.allowRTL(true);

const store = {
  load: async (): Promise<Session | null> => {
    const raw = await SecureStore.getItemAsync(SESSION_KEY);
    return raw ? (JSON.parse(raw) as Session) : null;
  },
  save: async (s: Session | null): Promise<void> => {
    if (s) await SecureStore.setItemAsync(SESSION_KEY, JSON.stringify(s));
    else await SecureStore.deleteItemAsync(SESSION_KEY);
  },
};

// لا نحمّل ExpoCrypto إطلاقاً: فشل تحميل الوحدة يُبلَّغ كخطأ فادح في Metro حتى لو التُقط. crypto.randomUUID إن وُجد، وإلا عشوائي محلي.
// We never load ExpoCrypto: a failed native-module load is reported by Metro as a fatal error even when caught. crypto.randomUUID if present, else a local random fallback.
const newId = makeUuid({
  native: () => {
    const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
    if (!c?.randomUUID) throw new Error('NO_RANDOM_UUID');
    return c.randomUUID();
  },
});

const HAPTIC_TYPE = {
  success: Haptics.NotificationFeedbackType.Success,
  error: Haptics.NotificationFeedbackType.Error,
  warning: Haptics.NotificationFeedbackType.Warning,
} as const;
// الإعدادات الجارية تُقرأ من متغير وحدة كي تعمل `feedback` أينما استُدعيت. The live settings sit in a module variable so `feedback` works wherever it is called.
let liveSettings: Settings = DEFAULT_SETTINGS;
// Metro يضمّن ملفات wav ويعيد رقم المصدر (require الثابتة هي الطريقة الوحيدة). Metro bundles wav files and returns a source id (a static require is the only way).
/* eslint-disable @typescript-eslint/no-require-imports */
const SOUND_SOURCE = {
  success: require('./assets/sounds/success.wav') as number,
  warning: require('./assets/sounds/warning.wav') as number,
  error: require('./assets/sounds/error.wav') as number,
} as const;
/* eslint-enable @typescript-eslint/no-require-imports */
const players = new Map<FeedbackKind, { seekTo: (s: number) => Promise<void>; play: () => void }>();
// الصوت يُحمَّل عند أول استعمال فقط؛ إن غابت الوحدة الأصلية (Expo Go قديم) يبقى المسح يعمل بصمت.
// The sound loads on first use only; if the native module is missing (an old Expo Go) scanning keeps working silently.
const playSound = async (kind: FeedbackKind): Promise<void> => {
  try {
    let p = players.get(kind);
    if (!p) {
      const { createAudioPlayer } = await import('expo-audio');
      p = createAudioPlayer(SOUND_SOURCE[kind]);
      players.set(kind, p);
    }
    await p.seekTo(0);
    p.play();
  } catch {
    /* لا صوت: لا يمنع المسح. No sound: never blocks scanning. */
  }
};
const feedback = (kind: FeedbackKind): void => {
  if (liveSettings.sound) void playSound(kind);
  if (liveSettings.vibration)
    void playFeedback(kind, {
      haptic: (k) => Haptics.notificationAsync(HAPTIC_TYPE[k]),
      vibrate: (pattern) => Vibration.vibrate(pattern),
    });
};

interface TaskLite {
  id: string;
  warehouseId?: string;
  taskNo: number;
  title: string;
}
const TASK_KEY = 'inventory.task.current';
// مفتاح الكاميرا القديم (قبل انتقاله للإعدادات)؛ يُقرأ مرة للترحيل ثم يُحذف. The old camera key (before it moved into settings); read once to migrate, then removed.
const CAMERA_KEY = 'inventory.scan.camera';
const DEVICE_SCANNER_KEY = 'inventory.scan.deviceScanner';

export const App = () => {
  const api = useMemo(
    () =>
      createApiClient({ baseUrl: BASE_URL, fetch: (u, i) => fetch(u, i as RequestInit), store }),
    [],
  );
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [form, setForm] = useState({
    companyCode: '',
    username: '',
    password: '',
  });
  const [message, setMessage] = useState('');
  // نتيجة آخر مسح بلون كبير. The last scan outcome as a big colour.
  const [outcome, setOutcome] = useState<ScanOutcome>(IDLE_OUTCOME);
  const [scanned, setScanned] = useState(0);
  // الموقع الحالي: قائمة مواقع مستودع المهمة والمختار منها (اختياري). The current location: the task warehouse's locations and the chosen one (optional).
  const [locations, setLocations] = useState<Loc[]>([]);
  const [locationId, setLocationId] = useState<string | null>(null);
  const [pickingLocation, setPickingLocation] = useState(false);
  // آخر المواد الممسوحة وتعديل كمية إحداها. The latest scans, and the quantity edit of one.
  const [recent, setRecent] = useState<RecentScan[]>([]);
  const [recentFilter, setRecentFilter] = useState<'all' | 'unknown' | 'matched'>('all');
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [queue, setQueue] = useState<readonly QueuedOp[]>([]);
  const [permission, requestPermission] = useCameraPermissions();
  const gate = useRef(createScanFilter());
  // المهمة الجارية والكمية للمسحة التالية. The current task and the quantity for the next scan.
  const [tasks, setTasks] = useState<TaskLite[]>([]);
  const [task, setTask] = useState<TaskLite | null>(null);
  const [progress, setProgress] = useState<Map<string, Progress>>(new Map());
  const [qty, setQty] = useState('1');
  // ملاحظة اختيارية تُلحق بالمسحة التالية ثم تُفرَّغ. An optional note attached to the next scan, then cleared.
  const [noteText, setNoteText] = useState('');
  // البحث عن صنف: 'add' يضيف عدّة له، و'link' يربط الباركود المجهول به. Item search: 'add' counts it, 'link' links the unknown barcode to it.
  const [searching, setSearching] = useState<'add' | 'link' | null>(null);
  const [searchText, setSearchText] = useState('');
  const [hits, setHits] = useState<ItemHit[]>([]);
  const [searchBusy, setSearchBusy] = useState(false);
  // إخفاء الكاميرا والتالف من إعدادات تبسيط العدّ، وماسح الجهاز الخارجي يكتب في حقل الباركود بلا لوحة مفاتيح.
  // Hiding the camera and damaged entry lives in the counting-simplification settings; an external device scanner types into the barcode field with no soft keyboard.
  const [deviceScanner, setDeviceScanner] = useState(false);
  const [manual, setManual] = useState('');
  const manualRef = useRef<ComponentRef<typeof TextInput>>(null);
  // الأصناف المطلوب إعادة عدّها من هذا المستخدم. Items this user was asked to recount.
  const [recounts, setRecounts] = useState<MyRecount[]>([]);
  // كلمة مرور مؤقتة: شاشة تغيير إجبارية قبل أي عمل. Temporary password: a forced change screen before any work.
  const [showQueue, setShowQueue] = useState(false);
  const [showMine, setShowMine] = useState(false);
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [showSettings, setShowSettings] = useState(false);
  const [showGuide, setShowGuide] = useState(false);
  const [showUnits, setShowUnits] = useState(false);
  // الإضاءة (الفلاش) لا تُحفظ: تُطفأ مع كل فتح للكاميرا. The torch is not saved: it goes off each time the camera opens.
  const [torch, setTorch] = useState(false);
  // تقرير المهمة للمشرف. The supervisor's task report.
  const [showReport, setShowReport] = useState(false);
  const [report, setReport] = useState<TaskReport | null>(null);
  const [reportMsg, setReportMsg] = useState('');
  // تنبيه غير خطأ في شاشة التقرير (مثلاً شُورك CSV نصاً). A non-error notice on the report screen (e.g. the CSV shared as text).
  const [reportNotice, setReportNotice] = useState('');
  const [reportBusy, setReportBusy] = useState(false);
  const [mine, setMine] = useState<MyCount[]>([]);
  // العدّة المطلوب تأكيد إبطالها (خطوة تأكيد ثانية). The count awaiting void confirmation (a second step).
  const [confirmVoid, setConfirmVoid] = useState<string | null>(null);
  const [mustChange, setMustChange] = useState(false);
  // تسجيل مادة غير معرّفة: آخر باركود مجهول، ونموذج التسجيل وصورتاه. Registering an unknown item: the last unknown barcode, the form and its photos.
  const [lastUnknown, setLastUnknown] = useState<string | null>(null);
  const [registering, setRegistering] = useState(false);
  const [reg, setReg] = useState({ name: '', price: '', note: '' });
  const [photos, setPhotos] = useState<{ product: Photo | null; barcode: Photo | null }>({
    product: null,
    barcode: null,
  });
  const photoData = useRef(new Map<string, string>());
  const [sending, setSending] = useState(false);
  const shotCamera = useRef<CameraView>(null);
  const uploaded = useRef(new Map<string, string>());
  // تسجيل تالف: الباركود والكمية والصورة، ومعرّف الحدث ثابت عبر إعادة المحاولة. Damaged: barcode, quantity, photo; the event id stays the same across retries.
  const [damaging, setDamaging] = useState(false);
  const [dmg, setDmg] = useState({ barcode: '', qty: '1' });
  const [dmgPhoto, setDmgPhoto] = useState<Photo | null>(null);
  const dmgEventId = useRef(newId());
  const dmgUploaded = useRef(new Map<string, string>());
  const [pw, setPw] = useState({ currentPassword: '', newPassword: '', confirm: '' });

  useEffect(() => {
    liveSettings = settings;
  }, [settings]);
  useEffect(() => {
    void api.isSignedIn().then(setSignedIn);
    void loadQueue(AsyncStorage).then(setQueue);
    // الإعدادات مع ترحيل مفتاح الكاميرا القديم إليها مرة واحدة. Settings, migrating the old camera key into them once.
    void (async () => {
      const [raw, legacy] = await Promise.all([
        AsyncStorage.getItem(SETTINGS_KEY).catch(() => null),
        AsyncStorage.getItem(CAMERA_KEY).catch(() => null),
      ]);
      const merged = withLegacyCamera(parseSettings(raw), raw, legacy);
      setSettings(merged);
      if (legacy !== null) {
        void saveSettings(AsyncStorage, merged);
        void AsyncStorage.removeItem(CAMERA_KEY).catch(() => undefined);
      }
    })();
    // آخر مهمة مختارة تبقى متاحة دون اتصال. The last chosen task stays available offline.
    void AsyncStorage.getItem(DEVICE_SCANNER_KEY).then((v) => setDeviceScanner(v === 'on'));
    void AsyncStorage.getItem(TASK_KEY).then((raw) => {
      if (raw) setTask(JSON.parse(raw) as TaskLite);
    });
  }, [api]);

  const loadTasks = async (): Promise<void> => {
    const list = await api.get<TaskLite[]>('/tasks?status=in_progress&pageSize=100');
    setTasks(list);
    void loadProgress(api).then(setProgress);
    if (list.length === 1 && !task) await chooseTask(list[0] as TaskLite);
    if (list.length === 0) setMessage('لا مهام جارية مسندة إليك');
  };
  const chooseTask = async (t: TaskLite): Promise<void> => {
    setTask(t);
    await AsyncStorage.setItem(TASK_KEY, JSON.stringify(t));
  };
  useEffect(() => {
    if (signedIn)
      loadTasks().catch((e: unknown) => {
        // جلسة محفوظة بكلمة مؤقتة (أُعيد فتح التطبيق) ترجع 403 هنا. A saved temp-password session gets 403 here.
        if (isPasswordChangeRequired(e)) setMustChange(true);
        else setMessage(`تعذّر تحميل المهام: ${e instanceof Error ? e.message : ''}`);
      });
  }, [signedIn]);

  const loadRecounts = async (): Promise<void> => {
    if (!task) return;
    const list = await loadMyRecounts(api, task.id);
    setRecounts(list);
    setMessage(list.length ? `مطلوب إعادة عدّ ${list.length} صنف` : 'لا إعادة عدّ مطلوبة منك');
  };

  useEffect(() => {
    setLocations([]);
    setLocationId(null);
    if (!signedIn || !task?.warehouseId) return;
    let alive = true;
    void loadLocations(api, task.warehouseId).then(async (list) => {
      if (!alive) return;
      setLocations(list);
      setLocationId(await loadSavedLocation(AsyncStorage, task.id, list));
    });
    return () => {
      alive = false;
    };
  }, [api, signedIn, task?.id, task?.warehouseId]);

  const chooseLocation = async (id: string | null): Promise<void> => {
    setLocationId(id);
    setPickingLocation(false);
    if (task) await saveLocation(AsyncStorage, task.id, id);
  };

  const loadMine = async (): Promise<void> => {
    if (!task) return;
    setMine(await loadMyCounts(api, task.id));
  };
  const doVoid = async (id: string): Promise<void> => {
    if (!task) return;
    const err = await voidMyCount(
      api,
      task.id,
      buildVoidEvent(id, newId, () => new Date()),
    );
    setConfirmVoid(null);
    setMessage(err ?? 'أُبطلت العدّة');
    await loadMine().catch((e: Error) => setMessage(`تعذّر التحميل: ${e.message}`));
  };

  const syncing = useRef(false);
  // مزامنة الطابور: يدوية برسالة، أو تلقائية صامتة (بعد مسح، عند العودة للمقدمة، ودورياً)
  // فالانقطاع القصير يُفرَّغ وحده عند عودة الاتصال دون انتظار زر. حارس يمنع مزامنتين معاً.
  // Queue sync: manual with a message, or silent automatic (after a scan, on foreground, and
  // periodically) so a brief drop drains itself when connectivity returns. A guard bars overlap.
  const sync = async (silent = false): Promise<void> => {
    if (syncing.current) return;
    syncing.current = true;
    try {
      const r = await runQueue({
        storage: AsyncStorage,
        now: () => Date.now(),
        // إرسال حقيقي: معرّف العملية = معرّف الحدث، فالتكرار آمن. Real send: op id = event id, so a resend is safe.
        send: (op) => sendScanOp(api, op),
      });
      setQueue(await loadQueue(AsyncStorage));
      if (!silent) setMessage(`أُرسل ${r.sent} · فشل ${r.failed} · متبقٍ ${r.remaining}`);
    } finally {
      syncing.current = false;
    }
  };
  const syncRef = useRef(sync);
  syncRef.current = sync;
  useEffect(() => {
    if (!signedIn) return;
    void syncRef.current(true);
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active')
        void wakePendingOps(AsyncStorage, Date.now()).then(() => syncRef.current(true));
    });
    const h = setInterval(() => void syncRef.current(true), 15000);
    return () => {
      sub.remove();
      clearInterval(h);
    };
  }, [signedIn]);

  const saveEdit = async (entry: RecentScan): Promise<void> => {
    if (!task || !editing) return;
    const q = validEdit(editing.text, entry.quantity);
    if (!q) {
      setMessage('أدخل كمية صالحة تختلف عن الحالية');
      return;
    }
    // ما زال في الطابور: تعديل محلي. وإلا أُرسل: إبطال وعدّ جديد (متصل). Still queued: a local edit. Otherwise sent: void + new count (online).
    if (await editQueuedQuantity(AsyncStorage, entry.id, q)) {
      setQueue(await loadQueue(AsyncStorage));
      setRecent((l) => replaceRecent(l, entry.id, { quantity: q }));
    } else {
      const fresh = newId();
      const err = await replaceSentCount(api, {
        taskId: task.id,
        oldId: entry.id,
        barcode: entry.barcode,
        quantity: q,
        newId: fresh,
        voidId: newId(),
        now: new Date(),
        ...(entry.locationId ? { locationId: entry.locationId } : {}),
        ...(entry.note ? { note: entry.note } : {}),
      });
      if (err) {
        setMessage(err);
        return;
      }
      setRecent((l) => replaceRecent(l, entry.id, { id: fresh, quantity: q }));
    }
    setEditing(null);
    setMessage('عُدّلت الكمية');
  };

  // المسح اليدوي أو بماسح الجهاز مقصود دائماً فلا يمرّ بمرشّح الكاميرا (يحتاج قراءتين ويقفل المكرر). Manual or device-scanner input is always intentional, so it skips the camera filter (two reads, repeat lock).
  const onScan = async (rawBarcode: string, intentional = false): Promise<void> => {
    const barcode = normalizeBarcode(rawBarcode);
    if (!intentional && !gate.current(barcode, Date.now())) return;
    if (!task) {
      feedback('warning');
      setOutcome({ tone: 'warning', title: 'اختر مهمة أولاً', detail: '' });
      return;
    }
    const quantity = parseQuantity(qty);
    if (!quantity) {
      feedback('warning');
      setOutcome({ tone: 'warning', title: 'كمية غير صالحة', detail: 'صحّح الكمية ثم أعد المسح' });
      return;
    }
    // الحفظ في الطابور أولاً وفي كل حال؛ البحث الفوري للتغذية الراجعة فقط.
    // Queue first, always; the instant lookup is feedback only.
    const note = parseNote(noteText);
    if (note === null) {
      feedback('warning');
      setOutcome({
        tone: 'warning',
        title: 'الملاحظة طويلة',
        detail: `الحد الأقصى ${NOTE_MAX} محرفاً`,
      });
      return;
    }
    const scanId = newId();
    setQueue(
      await addToQueue(
        AsyncStorage,
        buildScanOp({
          id: scanId,
          taskId: task.id,
          barcode,
          quantity,
          now: Date.now(),
          ...(locationId ? { locationId } : {}),
          ...(note ? { note } : {}),
        }),
        Date.now(),
      ),
    );
    setQty('1');
    setNoteText('');
    setScanned((n) => n + 1);
    setRecent((l) =>
      pushRecent(l, {
        id: scanId,
        barcode,
        name: null,
        quantity,
        ...(locationId ? { locationId } : {}),
        ...(note ? { note } : {}),
      }),
    );
    setOutcome({ tone: 'idle', title: 'جارٍ التسجيل…', detail: barcode });
    const fb = await lookupFeedback(() =>
      api.get<TaskLookup>(`/tasks/${task.id}/lookup/${encodeURIComponent(barcode)}`),
    );
    // صنف خارج النطاق لن يقبله الخادم أبداً: نسحبه من الطابور والقائمة بدل تركه فاشلاً. An out-of-scope item is never accepted by the server: pull it from the queue and the list instead of leaving it to fail.
    if (fb.kind === 'outOfScope') {
      await removeQueuedScan(AsyncStorage, scanId);
      setQueue(await loadQueue(AsyncStorage));
      setRecent((l) => l.filter((r) => r.id !== scanId));
      setScanned((n) => Math.max(0, n - 1));
    }
    feedback(
      fb.kind === 'found'
        ? 'success'
        : fb.kind === 'unknown' || fb.kind === 'outOfScope'
          ? 'error'
          : 'warning',
    );
    if (fb.kind === 'unknown') setLastUnknown(barcode);
    if (fb.kind === 'found') setRecent((l) => setRecentName(l, scanId, fb.name));
    setOutcome(outcomeFor(fb, barcode, findRecount(recounts, barcode)?.round));
    // محاولة إرسال فورية بعد فحص النطاق: المتصل يُفرَّغ، والمنقطع يبقى معلّقاً لعودة الاتصال.
    // An immediate send attempt after the scope check: online drains, offline stays pending.
    if (fb.kind !== 'outOfScope') void sync(true);
  };

  const submitManual = async (): Promise<void> => {
    const code = manualBarcode(manual);
    if (!code) {
      feedback('warning');
      setMessage('باركود غير صالح: بلا مسافات وحتى 64 محرفاً');
      return;
    }
    setMessage('');
    setManual('');
    await onScan(code, true);
    // ماسح الجهاز يبقى جاهزاً للقراءة التالية. The device scanner stays ready for the next read.
    if (deviceScanner) manualRef.current?.focus();
  };
  const changeSettings = (next: Settings): void => {
    setSettings(next);
    void saveSettings(AsyncStorage, next);
  };
  const toggleBarcodeType = (id: (typeof BARCODE_TYPES)[number]['id']): void => {
    const next = toggleType(settings.barcodeTypes, id);
    if (!next) {
      setMessage('يجب أن يبقى نوع واحد على الأقل');
      return;
    }
    setMessage('');
    changeSettings({ ...settings, barcodeTypes: next });
  };
  const toggleDeviceScanner = (): void => {
    setDeviceScanner((on) => {
      void AsyncStorage.setItem(DEVICE_SCANNER_KEY, on ? 'off' : 'on');
      return !on;
    });
  };
  const undoLast = async (): Promise<void> => {
    const last = recent[0];
    if (!task || !last) return;
    const r = await undoLastScan(
      { storage: AsyncStorage, api, taskId: task.id, newId, now: () => new Date() },
      last,
    );
    if (!r.ok) {
      feedback('warning');
      setMessage(r.error);
      return;
    }
    setQueue(await loadQueue(AsyncStorage));
    setRecent((l) => l.filter((x) => x.id !== last.id));
    setScanned((n) => Math.max(0, n - 1));
    setOutcome(IDLE_OUTCOME);
    setMessage(r.how === 'removed' ? 'أُلغي آخر مسح' : 'أُبطل آخر مسح');
  };

  if (signedIn === null) return <Text style={styles.center}>…</Text>;

  if (!signedIn)
    return (
      <Screen title="جرد المخزون" subtitle="سجّل الدخول للمتابعة">
        <Field
          label="رمز الشركة"
          value={form.companyCode}
          autoCapitalize="none"
          onChangeText={(v) => setForm({ ...form, companyCode: v })}
        />
        <Field
          label="اسم المستخدم"
          value={form.username}
          autoCapitalize="none"
          onChangeText={(v) => setForm({ ...form, username: v })}
        />
        <Field
          label="كلمة المرور"
          value={form.password}
          secureTextEntry
          onChangeText={(v) => setForm({ ...form, password: v })}
        />
        <Btn
          title="دخول"
          variant="primary"
          onPress={() => {
            api
              .login(form)
              .then((r) => {
                setMustChange(r.mustChangePassword);
                setMessage('');
                setSignedIn(true);
              })
              .catch((e: Error) => setMessage(e.message));
          }}
        />
        <Notice tone="error" text={message} />
        <StatusBar style="auto" />
      </Screen>
    );

  if (mustChange)
    return (
      <Screen title="تغيير كلمة المرور" subtitle="كلمة المرور مؤقتة، اختر كلمة جديدة للمتابعة">
        <Field
          label="كلمة المرور الحالية"
          value={pw.currentPassword}
          secureTextEntry
          onChangeText={(v) => setPw({ ...pw, currentPassword: v })}
        />
        <Field
          label="كلمة المرور الجديدة"
          value={pw.newPassword}
          secureTextEntry
          onChangeText={(v) => setPw({ ...pw, newPassword: v })}
        />
        <Field
          label="تأكيد كلمة المرور الجديدة"
          value={pw.confirm}
          secureTextEntry
          onChangeText={(v) => setPw({ ...pw, confirm: v })}
        />
        <Btn
          title="تغيير كلمة المرور"
          variant="primary"
          onPress={() => {
            void submitPasswordChange(api, pw).then((err) => {
              if (err) return setMessage(err);
              setPw({ currentPassword: '', newPassword: '', confirm: '' });
              setMessage('');
              setMustChange(false);
              loadTasks().catch((e: Error) => setMessage(e.message));
            });
          }}
        />
        <Btn
          title="خروج"
          variant="ghost"
          onPress={() => {
            void api.logout().then(() => {
              setMustChange(false);
              setSignedIn(false);
            });
          }}
        />
        <Notice tone="error" text={message} />
      </Screen>
    );

  const capture = async (which: 'product' | 'barcode'): Promise<void> => {
    // base64 يعطينا البايتات الفعلية فنرسلها كما هي (إرسال Blob من المسار أنتج ملفاً مرفوضاً 415 على الجهاز).
    // base64 gives us the real bytes to send as-is (sending a Blob from the path produced a file rejected with 415 on the device).
    const shot = await shotCamera.current?.takePictureAsync({ quality: 0.6, base64: true });
    if (shot?.base64) photoData.current.set(shot.uri, shot.base64);
    if (shot) setPhotos((p) => ({ ...p, [which]: { uri: shot.uri, mime: 'image/jpeg' } }));
  };
  const captureDamage = async (): Promise<void> => {
    const shot = await shotCamera.current?.takePictureAsync({ quality: 0.6, base64: true });
    if (!shot) return;
    if (shot.base64) photoData.current.set(shot.uri, shot.base64);
    setDmgPhoto({ uri: shot.uri, mime: 'image/jpeg' });
  };
  const sendDamaged = async (): Promise<void> => {
    if (!task || sending) return;
    setSending(true);
    const err = await submitDamaged(
      {
        api,
        load: async (uri) => {
          const b64 = photoData.current.get(uri);
          if (b64) {
            const bytes = decodeBase64(b64);
            return { content: bytes, size: bytes.length };
          }
          const blob = await (await fetch(uri)).blob();
          return { content: blob, size: blob.size };
        },
        uploaded: dmgUploaded.current,
      },
      {
        taskId: task.id,
        barcode: dmg.barcode,
        quantity: dmg.qty,
        photo: dmgPhoto,
        eventId: dmgEventId.current,
        now: Date.now(),
        ...(locationId ? { locationId } : {}),
      },
    );
    setSending(false);
    if (err) return setMessage(err);
    feedback('warning');
    setMessage('');
    setOutcome({ tone: 'warning', title: 'سُجّل التالف', detail: dmg.barcode });
    setDamaging(false);
    setDmg({ barcode: '', qty: '1' });
    setDmgPhoto(null);
    dmgEventId.current = newId();
    dmgUploaded.current.clear();
  };
  const runSearch = async (): Promise<void> => {
    if (!task) return;
    setSearchBusy(true);
    try {
      setHits(await searchItems(api, task.id, searchText));
      setMessage('');
    } catch {
      setMessage('تعذّر البحث، تحقق من الاتصال');
    } finally {
      setSearchBusy(false);
    }
  };
  const closeSearch = (): void => {
    setSearching(null);
    setSearchText('');
    setHits([]);
    setMessage('');
  };
  // اختيار صنف: الإضافة تعدّ باركوده الأساسي، والربط يضيف الباركود المجهول بديلاً له والمسحة المجهولة تُحتسب عند الإرسال. Picking: add counts its main barcode; link adds the unknown barcode as an alias and the unknown scan counts on send.
  const pickHit = async (hit: ItemHit): Promise<void> => {
    if (searching === 'link' && lastUnknown) {
      const err = await linkBarcodeToItem(api, hit.id, lastUnknown);
      if (err) {
        feedback('warning');
        setMessage(err);
        return;
      }
      // المسحة المجهولة ما زالت في الطابور فتُقبل عند الإرسال؛ إعادة عدّها هنا تُكرّر الكمية.
      // The unknown scan is still in the queue and is accepted on send; counting it again here would double the quantity.
      setLastUnknown(null);
      closeSearch();
      setMessage(`رُبط ${hit.name}، ستُحتسب المسحة عند الإرسال`);
      return;
    }
    closeSearch();
    await onScan(hit.barcode, true);
  };
  const sendUnknown = async (): Promise<void> => {
    if (!lastUnknown || sending) return;
    setSending(true);
    const err = await submitUnknownItem(
      {
        api,
        // الصورة تُقرأ كـ Blob من مسارها المحلي. The photo is read as a Blob from its local path.
        load: async (uri) => {
          const b64 = photoData.current.get(uri);
          if (b64) {
            const bytes = decodeBase64(b64);
            return { content: bytes, size: bytes.length };
          }
          const blob = await (await fetch(uri)).blob();
          return { content: blob, size: blob.size };
        },
        uploaded: uploaded.current,
      },
      {
        barcode: lastUnknown,
        ...reg,
        product: photos.product,
        barcodePhoto: photos.barcode,
        // سياق المهمة الجارية وموقعها الحالي يصلان المراجع. The running task and its current location reach the reviewer.
        ...(task ? { taskId: task.id } : {}),
        ...(locationId ? { locationId } : {}),
      },
    );
    setSending(false);
    if (err) return setMessage(err);
    setMessage(`أُرسلت المادة ${lastUnknown} للمراجعة`);
    setRegistering(false);
    setLastUnknown(null);
    setReg({ name: '', price: '', note: '' });
    setPhotos({ product: null, barcode: null });
    uploaded.current.clear();
  };

  if (searching)
    return (
      <Screen
        title={searching === 'link' ? 'ربط الباركود بصنف موجود' : 'إضافة صنف بالبحث'}
        subtitle={
          searching === 'link' && lastUnknown
            ? `الباركود: ${lastUnknown}`
            : 'بالاسم أو الرمز أو جزء من الباركود'
        }
      >
        <Field label="ابحث (حرفان على الأقل)" value={searchText} onChangeText={setSearchText} />
        <Btn
          title={searchBusy ? 'جارٍ البحث…' : 'بحث'}
          variant="primary"
          disabled={searchBusy}
          onPress={() => {
            runSearch().catch((e: Error) => setMessage(e.message));
          }}
        />
        {hits.map((h) => (
          <Btn
            key={h.id}
            title={`${h.name} · ${h.barcode}`}
            onPress={() => {
              pickHit(h).catch((e: Error) => setMessage(e.message));
            }}
          />
        ))}
        {hits.length === 0 && searchText.trim().length >= 2 && !searchBusy && (
          <Text style={styles.status}>اضغط بحث لعرض النتائج</Text>
        )}
        <Notice tone="error" text={message} />
        <Btn title="رجوع" variant="ghost" onPress={closeSearch} />
      </Screen>
    );

  // إخفاء التالف كلي: لا زر ولا شاشة. Hiding damaged is total: no button and no screen.
  if (damaging && !settings.hideDamaged)
    return (
      <Screen title="تسجيل كمية تالفة" subtitle="تُحسب منفصلة عن العدّ السليم، والصورة إلزامية">
        <Field
          label="الباركود"
          value={dmg.barcode}
          onChangeText={(v) => setDmg({ ...dmg, barcode: v })}
        />
        <Field
          label="الكمية التالفة"
          value={dmg.qty}
          keyboardType="decimal-pad"
          onChangeText={(v) => setDmg({ ...dmg, qty: v })}
        />
        {permission?.granted && <CameraView ref={shotCamera} style={styles.photo} />}
        <Btn
          title={dmgPhoto ? 'صورة التلف ✔ (أعد الالتقاط)' : 'التقاط صورة التلف'}
          onPress={() => {
            captureDamage().catch((e: Error) => setMessage(e.message));
          }}
        />
        <Btn
          title={sending ? 'جارٍ الإرسال…' : 'تسجيل التالف'}
          variant="primary"
          disabled={sending}
          onPress={() => {
            sendDamaged().catch((e: Error) => setMessage(e.message));
          }}
        />
        <Notice tone="error" text={message} />
        <Btn
          title="رجوع"
          variant="ghost"
          onPress={() => {
            setMessage('');
            setDamaging(false);
          }}
        />
      </Screen>
    );

  if (registering && lastUnknown)
    return (
      <Screen title="تسجيل مادة جديدة" subtitle={`الباركود: ${lastUnknown}`}>
        <Field label="الاسم" value={reg.name} onChangeText={(v) => setReg({ ...reg, name: v })} />
        <Field
          label="السعر (اختياري)"
          value={reg.price}
          keyboardType="decimal-pad"
          onChangeText={(v) => setReg({ ...reg, price: v })}
        />
        <Field
          label="ملاحظة (اختياري)"
          value={reg.note}
          onChangeText={(v) => setReg({ ...reg, note: v })}
        />
        {permission?.granted && <CameraView ref={shotCamera} style={styles.photo} />}
        <Btn
          title={photos.product ? 'صورة المنتج ✔ (أعد الالتقاط)' : 'التقاط صورة المنتج'}
          onPress={() => {
            capture('product').catch((e: Error) => setMessage(e.message));
          }}
        />
        <Btn
          title={photos.barcode ? 'صورة الباركود ✔ (أعد الالتقاط)' : 'التقاط صورة الباركود'}
          onPress={() => {
            capture('barcode').catch((e: Error) => setMessage(e.message));
          }}
        />
        <Btn
          title={sending ? 'جارٍ الإرسال…' : 'إرسال للمراجعة'}
          variant="primary"
          disabled={sending}
          onPress={() => {
            sendUnknown().catch((e: Error) => setMessage(e.message));
          }}
        />
        <Notice tone="error" text={message} />
        <Btn title="رجوع" variant="ghost" onPress={() => setRegistering(false)} />
      </Screen>
    );

  const openReport = async (): Promise<void> => {
    if (!task) return;
    setShowReport(true);
    setReport(null);
    setReportMsg('');
    setReportNotice('');
    setReportBusy(true);
    try {
      setReport(await loadTaskReport(api, task.id));
    } catch (e) {
      setReportMsg(reportErrorMessage(e));
    }
    setReportBusy(false);
  };
  // مشاركة ملف حقيقي عبر تطبيقات الجهاز؛ الوحدتان الأصليتان تُحمَّلان عند الحاجة فقط، فبناء قديم بلا هما يشارك CSV نصاً كما كان ولا ينهار.
  // Sharing a real file through the device apps; the native modules load only when needed, so an old build without them shares the CSV as text as before instead of crashing.
  const shareReportFile = async (kind: ReportFileKind): Promise<void> => {
    if (!task || reportBusy) return;
    setReportBusy(true);
    setReportMsg('');
    setReportNotice('');
    try {
      const outcome = await shareReport(
        {
          download: (k) => downloadReport(api, task.id, k),
          isAvailable: async () => {
            const Sharing = await import('expo-sharing');
            return Sharing.isAvailableAsync();
          },
          writeFile: async (name, content) => {
            const { File, Paths } = await import('expo-file-system');
            const file = new File(Paths.cache, name);
            await file.write(content);
            return file.uri;
          },
          shareFile: async (uri, file) => {
            const Sharing = await import('expo-sharing');
            await Sharing.shareAsync(uri, {
              mimeType: file.mimeType,
              UTI: file.uti,
              dialogTitle: file.dialogTitle,
            });
          },
          shareText: async (title, message) => {
            await Share.share({ title, message });
          },
        },
        task,
        kind,
      );
      if (outcome === 'text')
        setReportNotice('شُورك CSV نصاً لأن مشاركة الملفات غير متاحة في هذا البناء من التطبيق');
    } catch (e) {
      setReportMsg(shareErrorMessage(e, kind));
    }
    setReportBusy(false);
  };

  if (showReport && task)
    return (
      <Screen
        title="تقرير المهمة"
        subtitle={`#${task.taskNo} ${task.title}${report?.frozen ? ' · نتيجة مجمَّدة' : ''}`}
      >
        <Notice tone="error" text={reportMsg} />
        <Notice tone="warning" text={reportNotice} />
        {reportBusy && !report && <Notice text="جارٍ التحميل…" />}
        {report && (
          <>
            <Card>
              {summaryLines(report.summary).map((l) => (
                <View key={l.label} style={styles.reportLine}>
                  <Text style={styles.itemSub}>{l.label}</Text>
                  <Text style={[styles.reportValue, { color: toneColor[l.tone] }]}>{l.value}</Text>
                </View>
              ))}
            </Card>
            <Text style={styles.itemName}>
              {report.rows.length === 0 ? 'لا فروقات' : `أكبر الفروقات (${report.rows.length})`}
            </Text>
            {report.rows.map((r) => {
              const l = rowLine(r);
              return (
                <Card key={r.itemId}>
                  <Text style={styles.itemName}>{l.title}</Text>
                  <Text
                    style={[
                      styles.itemSub,
                      { color: toneColor[r.status === 'over' ? 'warning' : 'error'] },
                    ]}
                  >
                    {l.detail}
                  </Text>
                </Card>
              );
            })}
          </>
        )}
        <Btn
          title={reportBusy ? 'جارٍ العمل…' : 'مشاركة النتائج ملف CSV'}
          variant="primary"
          disabled={reportBusy}
          onPress={() => {
            shareReportFile('csv').catch((e: Error) => setReportMsg(e.message));
          }}
        />
        <Btn
          title="مشاركة التقرير ملف PDF"
          variant="secondary"
          disabled={reportBusy}
          onPress={() => {
            shareReportFile('pdf').catch((e: Error) => setReportMsg(e.message));
          }}
        />
        <Btn
          title="تحديث"
          variant="secondary"
          disabled={reportBusy}
          onPress={() => {
            openReport().catch((e: Error) => setReportMsg(e.message));
          }}
        />
        <Btn title="رجوع" variant="ghost" onPress={() => setShowReport(false)} />
      </Screen>
    );

  if (showMine)
    return (
      <Screen title="عدّاتي" subtitle={`${mine.length} عدّة في هذه المهمة`}>
        {mine.length === 0 && <Notice text="لا عدّات لك في هذه المهمة" />}
        {describeMyCounts(mine).map((r) => (
          <Card key={r.id}>
            <Text style={[styles.itemName, r.voided ? styles.struck : null]}>
              {r.itemName ?? r.barcode}
            </Text>
            <Text style={styles.itemSub}>
              {`× ${r.quantity}${r.unitName ? ` ${r.unitName}` : ''}${r.voided ? ' · مُبطَلة' : ''}`}
            </Text>
            {r.canVoid && confirmVoid !== r.id && (
              <Btn title="إبطال" onPress={() => setConfirmVoid(r.id)} />
            )}
            {r.canVoid && confirmVoid === r.id && (
              <>
                <Notice tone="warning" text="تأكيد إبطال هذه العدّة؟" />
                <View style={styles.row2}>
                  <Btn
                    flex
                    title="نعم، أبطل"
                    variant="danger"
                    onPress={() => {
                      void doVoid(r.id);
                    }}
                  />
                  <Btn flex title="تراجع" onPress={() => setConfirmVoid(null)} />
                </View>
              </>
            )}
          </Card>
        ))}
        <Notice text={message} />
        <Btn
          title="رجوع"
          variant="ghost"
          onPress={() => {
            setConfirmVoid(null);
            setShowMine(false);
          }}
        />
      </Screen>
    );

  if (showQueue)
    return (
      <Screen title="الطابور" subtitle={`${queue.length} عملية`}>
        {queue.length === 0 && <Notice text="لا عمليات معلّقة" />}
        {describeQueue(queue).map((r) => (
          <Card key={r.id}>
            <Text style={styles.itemName}>{`${r.barcode} × ${r.quantity}`}</Text>
            <Notice
              tone={r.state === 'failed' ? 'error' : 'warning'}
              text={`${r.state === 'failed' ? 'فشل' : 'بانتظار الإرسال'}${r.reason ? ` (${r.reason})` : ''}`}
            />
            {r.state === 'failed' && (
              <Btn
                title="تجاهل"
                onPress={() => {
                  void discardFailedOp(AsyncStorage, r.id).then(setQueue);
                }}
              />
            )}
          </Card>
        ))}
        <View style={styles.row2}>
          <Btn
            flex
            title="مزامنة"
            variant="primary"
            onPress={() => {
              sync().catch((e: Error) => setMessage(`خطأ: ${e.message}`));
            }}
          />
          <Btn
            flex
            title="إعادة محاولة الفاشل"
            onPress={() => {
              void retryFailedOps(AsyncStorage, Date.now()).then(setQueue);
            }}
          />
        </View>
        <Notice text={message} />
        <Btn title="رجوع" variant="ghost" onPress={() => setShowQueue(false)} />
      </Screen>
    );

  if (showGuide) return <GuideScreen onBack={() => setShowGuide(false)} />;
  if (showUnits) return <UnitsScreen api={api} onBack={() => setShowUnits(false)} />;

  if (showSettings)
    return (
      <Screen title="الإعدادات" subtitle="تُحفظ على هذا الجهاز">
        <Card>
          <View style={styles.reportLine}>
            <Text style={styles.itemName}>صوت المسح</Text>
            <Switch
              accessibilityLabel="صوت المسح"
              value={settings.sound}
              onValueChange={(v) => changeSettings({ ...settings, sound: v })}
            />
          </View>
          <Text style={styles.itemSub}>
            صفارة عند قراءة باركود، ونغمة مختلفة لغير المعرّف والتحذير.
          </Text>
          <View style={styles.reportLine}>
            <Text style={styles.itemName}>اهتزاز المسح</Text>
            <Switch
              accessibilityLabel="اهتزاز المسح"
              value={settings.vibration}
              onValueChange={(v) => changeSettings({ ...settings, vibration: v })}
            />
          </View>
          <Text style={styles.itemSub}>اهتزاز قصير عند كل قراءة، ومضاعف للخطأ والتحذير.</Text>
        </Card>
        <Card>
          <Text style={styles.itemName}>تبسيط العدّ</Text>
          <View style={styles.reportLine}>
            <Text style={styles.itemName}>إخفاء تسجيل التالف</Text>
            <Switch
              accessibilityLabel="إخفاء تسجيل التالف"
              value={settings.hideDamaged}
              onValueChange={(v) => {
                if (v) setDamaging(false);
                changeSettings({ ...settings, hideDamaged: v });
              }}
            />
          </View>
          <Text style={styles.itemSub}>
            يختفي زر «تسجيل تالف» كلياً من شاشة العدّ، لمن لا يتعامل مع الكميات التالفة.
          </Text>
          <View style={styles.reportLine}>
            <Text style={styles.itemName}>إخفاء الكاميرا</Text>
            <Switch
              accessibilityLabel="إخفاء الكاميرا"
              value={settings.hideCamera}
              onValueChange={(v) => {
                if (v) setTorch(false);
                changeSettings({ ...settings, hideCamera: v });
              }}
            />
          </View>
          <Text style={styles.itemSub}>
            تخفى كاميرا المسح وزر الإضاءة من شاشة العدّ؛ يبقى المسح بقارئ الجهاز والإدخال اليدوي
            والطابور كما هي.
          </Text>
        </Card>
        {(['1d', '2d'] as const).map((dim) => (
          <Card key={dim}>
            <Text style={styles.itemName}>
              {dim === '1d' ? 'باركود خطي (1D)' : 'باركود ثنائي الأبعاد (2D)'}
            </Text>
            {BARCODE_TYPES.filter((t) => t.dim === dim).map((t) => (
              <View key={t.id} style={styles.reportLine}>
                <Text style={styles.itemSub}>{t.label}</Text>
                <Switch
                  accessibilityLabel={t.label}
                  value={settings.barcodeTypes.includes(t.id)}
                  onValueChange={() => toggleBarcodeType(t.id)}
                />
              </View>
            ))}
          </Card>
        ))}
        <Text style={styles.itemSub}>
          الكاميرا تقرأ الأنواع المحددة فقط، فتحديد ما تحتاجه يسرّع القراءة ويمنع قراءة رموز غير
          مقصودة. ماسح جهاز الـ PDA يُضبط من إعدادات الجهاز نفسه.
        </Text>
        <Notice tone="error" text={message} />
        <Btn
          title="رجوع"
          variant="ghost"
          onPress={() => {
            setMessage('');
            setShowSettings(false);
          }}
        />
      </Screen>
    );

  if (!task)
    return (
      <Screen title="اختر مهمة الجرد" subtitle="المهام الجارية المسندة إليك">
        {tasks.map((t) => (
          <Card key={t.id}>
            <Text style={styles.taskCardNo}>{`#${t.taskNo}`}</Text>
            <Text style={styles.taskCardTitle}>{t.title}</Text>
            {progress.get(t.id) && (
              <View accessible accessibilityLabel={progress.get(t.id)?.label}>
                <View style={styles.progressTrack}>
                  <View
                    style={[styles.progressFill, { width: `${progress.get(t.id)?.percent ?? 0}%` }]}
                  />
                </View>
                <Text style={styles.itemSub}>
                  {`${progress.get(t.id)?.label} · ${progress.get(t.id)?.percent}%`}
                </Text>
              </View>
            )}
            <Btn
              title="ابدأ الجرد"
              variant="primary"
              onPress={() => {
                void chooseTask(t);
              }}
            />
          </Card>
        ))}
        <Btn
          title="تحديث"
          variant="ghost"
          onPress={() => {
            loadTasks().catch((e: Error) => setMessage(e.message));
          }}
        />
        <Btn title="الشروحات خطوة بخطوة" variant="secondary" onPress={() => setShowGuide(true)} />
        <Btn title="الوحدات" variant="secondary" onPress={() => setShowUnits(true)} />
        <Btn title="الإعدادات" variant="ghost" onPress={() => setShowSettings(true)} />
        <Notice text={message} />
      </Screen>
    );

  if (pickingLocation)
    return (
      <Screen title="الموقع الحالي" subtitle="كل مسح بعد الاختيار يُسجَّل على هذا الموقع">
        <Btn
          title="بلا موقع"
          variant={locationId === null ? 'primary' : 'secondary'}
          onPress={() => {
            void chooseLocation(null);
          }}
        />
        {locations.map((l) => (
          <Btn
            key={l.id}
            title={locationLabel(l)}
            variant={locationId === l.id ? 'primary' : 'secondary'}
            onPress={() => {
              void chooseLocation(l.id);
            }}
          />
        ))}
        <Btn title="رجوع" variant="ghost" onPress={() => setPickingLocation(false)} />
      </Screen>
    );

  // معاينة ناتج التعبير قبل الحفظ (6*24 ← = 144)؛ undefined لرقم عادي فلا تظهر.
  // Preview of the expression result before saving (6*24 → = 144); undefined for a plain number.
  const qtyExpr = isQuantityExpression(qty) ? evaluateQuantity(qty) : undefined;
  // تبسيط العدّ: التالف والكاميرا يظهران أو يختفيان بحسب الإعدادات، والباقي ثابت. Counting simplification: damaged and camera show or hide per settings; the rest is unchanged.
  const vis = countingVisibility(settings);

  return (
    <SafeAreaView style={styles.screen}>
      <View style={styles.header}>
        <Text style={styles.taskTitle} numberOfLines={1}>
          #{task.taskNo} {task.title}
        </Text>
        <View style={styles.pills}>
          <Text style={styles.pill}>{`ممسوح: ${scanned}`}</Text>
          <Text style={styles.pill}>{`بانتظار الإرسال: ${queue.length}`}</Text>
        </View>
      </View>
      {locations.length > 0 && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="تغيير الموقع الحالي"
          onPress={() => setPickingLocation(true)}
          style={styles.locBar}
        >
          <Text style={styles.locText} numberOfLines={1}>
            {`الموقع الحالي: ${
              locations.find((l) => l.id === locationId)
                ? locationLabel(locations.find((l) => l.id === locationId) as Loc)
                : 'بلا موقع'
            }`}
          </Text>
          <Text style={styles.locChange}>تغيير</Text>
        </Pressable>
      )}
      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        <Btn
          title={deviceScanner ? 'ماسح الجهاز: مفعّل' : 'ماسح الجهاز'}
          variant={deviceScanner ? 'primary' : 'secondary'}
          onPress={toggleDeviceScanner}
        />
        {vis.damaged && (
          <Btn
            title="تسجيل تالف (بصورة)"
            variant="secondary"
            onPress={() => {
              setMessage('');
              setDmg({ barcode: recent[0]?.barcode ?? '', qty: '1' });
              setDamaging(true);
            }}
          />
        )}
        {vis.camera && (
          <View style={styles.cameraBox}>
            {permission?.granted ? (
              <CameraView
                style={styles.camera}
                enableTorch={torch}
                barcodeScannerSettings={{ barcodeTypes: settings.barcodeTypes }}
                onBarcodeScanned={(r) => {
                  onScan(r.data).catch((e: Error) => setMessage(`خطأ: ${e.message}`));
                }}
              />
            ) : (
              <View style={styles.cameraOff}>
                <Btn
                  title="السماح بالكاميرا"
                  variant="primary"
                  onPress={() => void requestPermission()}
                />
              </View>
            )}
            <View pointerEvents="none" style={styles.frame} />
          </View>
        )}
        {vis.camera && permission?.granted && (
          <Btn
            title={torch ? 'الإضاءة: مفعّلة' : 'الإضاءة'}
            variant={torch ? 'primary' : 'secondary'}
            onPress={() => setTorch((v) => !v)}
          />
        )}
        <View style={styles.manualRow}>
          <TextInput
            ref={manualRef}
            style={styles.manualInput}
            value={manual}
            onChangeText={setManual}
            onSubmitEditing={() => {
              submitManual().catch((e: Error) => setMessage(`خطأ: ${e.message}`));
            }}
            placeholder={deviceScanner ? 'جاهز للمسح (ماسح الجهاز)' : 'اكتب الباركود ثم اضغط إدخال'}
            accessibilityLabel="الباركود"
            autoCapitalize="none"
            autoCorrect={false}
            blurOnSubmit={false}
            returnKeyType="done"
            autoFocus={deviceScanner}
            showSoftInputOnFocus={!deviceScanner}
          />
          <Btn
            title="إدخال"
            variant="primary"
            onPress={() => {
              submitManual().catch((e: Error) => setMessage(`خطأ: ${e.message}`));
            }}
          />
        </View>
        <View
          style={[styles.outcome, { backgroundColor: toneColor[outcome.tone] }]}
          accessibilityLiveRegion="polite"
        >
          <Text style={styles.outcomeTitle} numberOfLines={2}>
            {outcome.title}
          </Text>
          {outcome.detail ? <Text style={styles.outcomeDetail}>{outcome.detail}</Text> : null}
        </View>
        <View style={styles.qtyRow}>
          <Btn title="−" onPress={() => setQty((q) => stepQty(q, -1))} />
          <TextInput
            style={styles.qtyInput}
            value={qty}
            keyboardType="decimal-pad"
            onChangeText={setQty}
            placeholder="الكمية"
            accessibilityLabel="الكمية"
          />
          <Btn title="+" onPress={() => setQty((q) => stepQty(q, 1))} />
        </View>
        {qtyExpr !== undefined ? (
          <Text style={styles.qtyPreview} accessibilityLiveRegion="polite">
            {qtyExpr !== null ? `= ${qtyExpr}` : 'تعبير غير صالح'}
          </Text>
        ) : null}
        <TextInput
          style={styles.manualInput}
          value={noteText}
          onChangeText={setNoteText}
          placeholder="ملاحظة على المسحة التالية (اختياري)"
          accessibilityLabel="ملاحظة"
          maxLength={NOTE_MAX + 20}
        />
        <Btn
          title="إضافة صنف بالبحث"
          variant="secondary"
          disabled={!task}
          onPress={() => {
            setMessage('');
            setSearching('add');
          }}
        />
        <Btn
          title="تراجع عن آخر مسح"
          variant="secondary"
          disabled={recent.length === 0}
          onPress={() => {
            undoLast().catch((e: Error) => setMessage(`خطأ: ${e.message}`));
          }}
        />
        {recent.length > 0 && (
          <View style={styles.recents}>
            <Text style={styles.recountsTitle}>{`آخر ما جُرد (${recent.length})`}</Text>
            <Text style={styles.recentSub}>
              {`الأسطر: ${recent.length} · مجموع المجرود: ${recent.reduce((a, r) => a + Number(r.quantity || 0), 0)}`}
            </Text>
            <View style={styles.row2}>
              <Btn
                flex
                title={`الكل (${recent.length})`}
                variant={recentFilter === 'all' ? 'primary' : 'secondary'}
                onPress={() => setRecentFilter('all')}
              />
              <Btn
                flex
                title={`غير معرّف (${recent.filter((r) => !r.name).length})`}
                variant={recentFilter === 'unknown' ? 'primary' : 'secondary'}
                onPress={() => setRecentFilter('unknown')}
              />
              <Btn
                flex
                title={`مطابق (${recent.filter((r) => r.name).length})`}
                variant={recentFilter === 'matched' ? 'primary' : 'secondary'}
                onPress={() => setRecentFilter('matched')}
              />
            </View>
            {recent
              .filter((r) =>
                recentFilter === 'all'
                  ? true
                  : recentFilter === 'unknown'
                    ? !r.name
                    : Boolean(r.name),
              )
              .map((r) => {
                const queued = queue.some((q) => q.id === r.id);
                const open = editing?.id === r.id;
                return (
                  <View key={r.id} style={styles.recentRow}>
                    <View style={styles.recentMain}>
                      <Text style={styles.recentName} numberOfLines={1}>
                        {r.name ?? 'مادة غير معرّفة'}
                      </Text>
                      <Text style={styles.recentSub}>
                        {`${r.name ? `${r.barcode} · ` : ''}${queued ? 'بانتظار الإرسال' : 'أُرسل'}`}
                      </Text>
                    </View>
                    {open ? (
                      <>
                        <TextInput
                          style={styles.editInput}
                          value={editing.text}
                          keyboardType="decimal-pad"
                          autoFocus
                          onChangeText={(text) => setEditing({ id: r.id, text })}
                          accessibilityLabel="الكمية الجديدة"
                        />
                        <Btn
                          title="حفظ"
                          variant="primary"
                          onPress={() => {
                            saveEdit(r).catch((e: Error) => setMessage(`خطأ: ${e.message}`));
                          }}
                        />
                        <Btn title="إلغاء" variant="ghost" onPress={() => setEditing(null)} />
                      </>
                    ) : (
                      <>
                        <Text style={styles.recentQty}>{`× ${r.quantity}`}</Text>
                        <Btn
                          title="تعديل"
                          onPress={() => setEditing({ id: r.id, text: r.quantity })}
                        />
                      </>
                    )}
                  </View>
                );
              })}
          </View>
        )}
        {lastUnknown && outcome.tone === 'error' && (
          <Btn
            title={`اربط ${lastUnknown} بصنف موجود`}
            onPress={() => {
              setMessage('');
              setSearching('link');
            }}
          />
        )}
        {lastUnknown && outcome.tone === 'error' && (
          <Btn
            title={`سجّل ${lastUnknown} كمادة جديدة`}
            variant="primary"
            onPress={() => {
              setMessage('');
              setRegistering(true);
            }}
          />
        )}
        {message ? <Text style={styles.status}>{message}</Text> : null}
        {recounts.length > 0 && (
          <View style={styles.recounts}>
            <Text style={styles.recountsTitle}>{`إعادة العدّ المطلوبة (${recounts.length})`}</Text>
            {recounts.map((r) => (
              <Text key={r.itemId} style={styles.recountRow}>
                {r.name} ({r.barcode}) · الجولة {r.round}
              </Text>
            ))}
          </View>
        )}
        <View style={styles.row2}>
          <Btn
            flex
            title={`مزامنة (${queue.length})`}
            onPress={() => {
              sync().catch((e: Error) => setMessage(`خطأ: ${e.message}`));
            }}
          />
          <Btn flex title="الطابور" onPress={() => setShowQueue(true)} />
        </View>
        <Btn title="الشروحات خطوة بخطوة" variant="secondary" onPress={() => setShowGuide(true)} />
        <Btn title="الوحدات" variant="secondary" onPress={() => setShowUnits(true)} />
        <Btn title="الإعدادات" variant="secondary" onPress={() => setShowSettings(true)} />
        <Btn
          title="تقرير المهمة (للمشرف)"
          variant="secondary"
          onPress={() => {
            openReport().catch((e: Error) => setReportMsg(e.message));
          }}
        />
        <View style={styles.row2}>
          <Btn
            flex
            title="عدّاتي"
            onPress={() => {
              setMessage('');
              setShowMine(true);
              loadMine().catch((e: Error) => setMessage(`تعذّر التحميل: ${e.message}`));
            }}
          />
          <Btn
            flex
            title="إعادة العدّ"
            onPress={() => {
              loadRecounts().catch((e: Error) => setMessage(`تعذّر التحميل: ${e.message}`));
            }}
          />
        </View>
        <View style={styles.row2}>
          <Btn
            flex
            variant="ghost"
            title="تغيير المهمة"
            onPress={() => {
              setTask(null);
              void AsyncStorage.removeItem(TASK_KEY);
              loadTasks().catch((e: Error) => setMessage(e.message));
            }}
          />
          <Btn
            flex
            variant="ghost"
            title="خروج"
            onPress={() => {
              void api.logout().then(() => {
                setTask(null);
                void AsyncStorage.removeItem(TASK_KEY);
                setSignedIn(false);
              });
            }}
          />
        </View>
      </ScrollView>
      <StatusBar style="auto" />
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  center: { flex: 1, textAlign: 'center', marginTop: 80 },
  camera: { height: 300 },
  photo: { height: 220 },
  row: { paddingVertical: 6, gap: 4 },
  screen: { flex: 1, padding: 16, gap: 12, backgroundColor: colors.page },
  header: {
    gap: 10,
    backgroundColor: colors.primaryDark,
    borderRadius: 24,
    padding: 18,
    shadowColor: '#033d2b',
    shadowOpacity: 0.3,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 8 },
    elevation: 4,
  },
  taskTitle: { fontSize: 21, fontWeight: '800', color: '#ffffff' },
  pills: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  pill: {
    fontSize: 14,
    fontWeight: '600',
    color: '#ffffff',
    backgroundColor: colors.primaryDark,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 4,
    overflow: 'hidden',
  },
  taskCardNo: { fontSize: 14, fontWeight: '700', color: colors.primary },
  taskCardTitle: { fontSize: 18, fontWeight: '700', color: colors.text },
  reportLine: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  reportValue: { fontSize: 18, fontWeight: '700' },
  progressTrack: {
    height: 12,
    borderRadius: 999,
    backgroundColor: colors.border,
    overflow: 'hidden',
    marginVertical: 6,
  },
  progressFill: { height: 12, backgroundColor: colors.accent, borderRadius: 999 },
  manualRow: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  manualInput: {
    flex: 1,
    minHeight: 48,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 14,
    backgroundColor: colors.surface,
    paddingHorizontal: 12,
    fontSize: 16,
    color: colors.text,
    textAlign: 'left',
  },
  cameraBox: { height: 280, borderRadius: 24, overflow: 'hidden', backgroundColor: '#000' },
  cameraOff: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 16 },
  frame: {
    position: 'absolute',
    top: '20%',
    bottom: '20%',
    start: '10%',
    end: '10%',
    borderWidth: 3,
    borderColor: colors.accent,
    borderRadius: 18,
  },
  outcome: { borderRadius: 22, padding: 18, minHeight: 96, justifyContent: 'center', gap: 4 },
  outcomeTitle: { fontSize: 27, fontWeight: '800', color: '#ffffff' },
  outcomeDetail: { fontSize: 16, color: '#ffffff' },
  qtyRow: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  qtyInput: {
    flex: 1,
    minHeight: 48,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 14,
    backgroundColor: colors.surface,
    textAlign: 'center',
    fontSize: 22,
    fontWeight: '700',
  },
  qtyPreview: { color: colors.muted, textAlign: 'center', fontSize: 16, fontWeight: '700' },
  status: { color: colors.muted },
  recounts: {
    backgroundColor: colors.surface,
    borderRadius: 20,
    padding: 14,
    gap: 6,
    borderWidth: 1,
    borderColor: colors.border,
  },
  recountsTitle: { fontWeight: '700', color: colors.text },
  recountRow: { color: colors.text },
  row2: { flexDirection: 'row', gap: 8 },
  scroll: { gap: 10, paddingBottom: 24 },
  locBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 54,
    borderRadius: 16,
    paddingHorizontal: 14,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  locText: { flex: 1, fontWeight: '600', color: colors.text },
  locChange: { fontWeight: '700', color: colors.primary },
  itemName: { fontSize: 17, fontWeight: '700', color: colors.text },
  itemSub: { fontSize: 15, color: colors.muted },
  struck: { textDecorationLine: 'line-through', color: colors.muted },
  recents: {
    backgroundColor: colors.surface,
    borderRadius: 20,
    padding: 14,
    gap: 10,
    borderWidth: 1,
    borderColor: colors.border,
  },
  recentRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  recentMain: { flex: 1, gap: 2 },
  recentName: { fontSize: 16, fontWeight: '600', color: colors.text },
  recentSub: { fontSize: 12, color: colors.muted },
  recentQty: { fontSize: 18, fontWeight: '700', color: colors.text },
  editInput: {
    width: 72,
    minHeight: 48,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 14,
    textAlign: 'center',
    fontSize: 18,
  },
});
