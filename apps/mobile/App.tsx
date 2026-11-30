import AsyncStorage from '@react-native-async-storage/async-storage';
import { createScanFilter } from '@inventory/shared';
import type { QueuedOp } from '@inventory/shared';
import { CameraView, useCameraPermissions } from 'expo-camera';
import * as Haptics from 'expo-haptics';
import * as SecureStore from 'expo-secure-store';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Button,
  FlatList,
  I18nManager,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  Vibration,
  View,
} from 'react-native';
import { createApiClient } from './src/api';
import type { Session } from './src/api';
import { playFeedback } from './src/feedback';
import type { FeedbackKind } from './src/feedback';
import { isPasswordChangeRequired, submitPasswordChange } from './src/password';
import { findRecount, loadMyRecounts } from './src/recounts';
import type { MyRecount } from './src/recounts';
import { lookupFeedback } from './src/scan';
import { IDLE_OUTCOME, outcomeFor, stepQty } from './src/scan-result';
import type { ScanOutcome } from './src/scan-result';
import {
  editQueuedQuantity,
  pushRecent,
  replaceRecent,
  replaceSentCount,
  setRecentName,
  validEdit,
} from './src/recent-scans';
import type { RecentScan } from './src/recent-scans';
import { colors, toneColor } from './src/theme';
import { Btn } from './src/ui';
import { buildScanOp, parseQuantity, sendScanOp } from './src/scan-events';
import { describeQueue } from './src/queue-view';
import { buildVoidEvent, describeMyCounts, loadMyCounts, voidMyCount } from './src/my-counts';
import type { MyCount } from './src/my-counts';
import { submitUnknownItem } from './src/register-unknown';
import { decodeBase64 } from './src/base64';
import { makeUuid } from './src/uuid';
import type { Photo } from './src/register-unknown';
import { addToQueue, discardFailedOp, loadQueue, retryFailedOps, runQueue } from './src/sync';

// مسبار (س-1): شاشتان فقط للتحقق من الكاميرا والطابور والمزامنة على جهاز حقيقي، لا واجهة نهائية.
// Spike (س-1): two screens only, to verify camera, queue and sync on a real device; not the final UI.
const BASE_URL = 'https://inv.amrodev.com';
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
const feedback = (kind: FeedbackKind): void => {
  void playFeedback(kind, {
    haptic: (k) => Haptics.notificationAsync(HAPTIC_TYPE[k]),
    vibrate: (pattern) => Vibration.vibrate(pattern),
  });
};

interface TaskLite {
  id: string;
  taskNo: number;
  title: string;
}
const TASK_KEY = 'inventory.task.current';

export const App = () => {
  const api = useMemo(
    () =>
      createApiClient({ baseUrl: BASE_URL, fetch: (u, i) => fetch(u, i as RequestInit), store }),
    [],
  );
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [form, setForm] = useState({
    companyCode: 'demo',
    username: 'demo.auditor1',
    password: '',
  });
  const [message, setMessage] = useState('');
  // نتيجة آخر مسح بلون كبير. The last scan outcome as a big colour.
  const [outcome, setOutcome] = useState<ScanOutcome>(IDLE_OUTCOME);
  const [scanned, setScanned] = useState(0);
  // آخر المواد الممسوحة وتعديل كمية إحداها. The latest scans, and the quantity edit of one.
  const [recent, setRecent] = useState<RecentScan[]>([]);
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [queue, setQueue] = useState<readonly QueuedOp[]>([]);
  const [permission, requestPermission] = useCameraPermissions();
  const gate = useRef(createScanFilter());
  // المهمة الجارية والكمية للمسحة التالية. The current task and the quantity for the next scan.
  const [tasks, setTasks] = useState<TaskLite[]>([]);
  const [task, setTask] = useState<TaskLite | null>(null);
  const [qty, setQty] = useState('1');
  // الأصناف المطلوب إعادة عدّها من هذا المستخدم. Items this user was asked to recount.
  const [recounts, setRecounts] = useState<MyRecount[]>([]);
  // كلمة مرور مؤقتة: شاشة تغيير إجبارية قبل أي عمل. Temporary password: a forced change screen before any work.
  const [showQueue, setShowQueue] = useState(false);
  const [showMine, setShowMine] = useState(false);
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
  const [pw, setPw] = useState({ currentPassword: '', newPassword: '', confirm: '' });

  useEffect(() => {
    void api.isSignedIn().then(setSignedIn);
    void loadQueue(AsyncStorage).then(setQueue);
    // آخر مهمة مختارة تبقى متاحة دون اتصال. The last chosen task stays available offline.
    void AsyncStorage.getItem(TASK_KEY).then((raw) => {
      if (raw) setTask(JSON.parse(raw) as TaskLite);
    });
  }, [api]);

  const loadTasks = async (): Promise<void> => {
    const list = await api.get<TaskLite[]>('/tasks?status=in_progress&pageSize=100');
    setTasks(list);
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

  const sync = async (): Promise<void> => {
    const r = await runQueue({
      storage: AsyncStorage,
      now: () => Date.now(),
      // إرسال حقيقي: معرّف العملية = معرّف الحدث، فالتكرار آمن. Real send: op id = event id, so a resend is safe.
      send: (op) => sendScanOp(api, op),
    });
    setQueue(await loadQueue(AsyncStorage));
    setMessage(`أُرسل ${r.sent} · فشل ${r.failed} · متبقٍ ${r.remaining}`);
  };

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

  const onScan = async (barcode: string): Promise<void> => {
    if (!gate.current(barcode, Date.now())) return;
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
        }),
        Date.now(),
      ),
    );
    setQty('1');
    setScanned((n) => n + 1);
    setRecent((l) => pushRecent(l, { id: scanId, barcode, name: null, quantity }));
    setOutcome({ tone: 'idle', title: 'جارٍ التسجيل…', detail: barcode });
    const fb = await lookupFeedback(() =>
      api.get<{ name: string }>(`/items/by-barcode/${barcode}`),
    );
    feedback(fb.kind === 'found' ? 'success' : fb.kind === 'unknown' ? 'error' : 'warning');
    if (fb.kind === 'unknown') setLastUnknown(barcode);
    if (fb.kind === 'found') setRecent((l) => setRecentName(l, scanId, fb.name));
    setOutcome(outcomeFor(fb, barcode, findRecount(recounts, barcode)?.round));
  };

  if (signedIn === null) return <Text style={styles.center}>…</Text>;

  if (!signedIn)
    return (
      <SafeAreaView style={styles.page}>
        <TextInput
          style={styles.input}
          value={form.companyCode}
          autoCapitalize="none"
          onChangeText={(v) => setForm({ ...form, companyCode: v })}
          placeholder="رمز الشركة"
        />
        <TextInput
          style={styles.input}
          value={form.username}
          autoCapitalize="none"
          onChangeText={(v) => setForm({ ...form, username: v })}
          placeholder="اسم المستخدم"
        />
        <TextInput
          style={styles.input}
          value={form.password}
          secureTextEntry
          onChangeText={(v) => setForm({ ...form, password: v })}
          placeholder="كلمة المرور"
        />
        <Button
          title="دخول"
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
        <Text>{message}</Text>
        <StatusBar style="auto" />
      </SafeAreaView>
    );

  if (mustChange)
    return (
      <SafeAreaView style={styles.page}>
        <Text>كلمة المرور مؤقتة، اختر كلمة جديدة للمتابعة</Text>
        <TextInput
          style={styles.input}
          value={pw.currentPassword}
          secureTextEntry
          onChangeText={(v) => setPw({ ...pw, currentPassword: v })}
          placeholder="كلمة المرور الحالية"
          accessibilityLabel="كلمة المرور الحالية"
        />
        <TextInput
          style={styles.input}
          value={pw.newPassword}
          secureTextEntry
          onChangeText={(v) => setPw({ ...pw, newPassword: v })}
          placeholder="كلمة المرور الجديدة"
          accessibilityLabel="كلمة المرور الجديدة"
        />
        <TextInput
          style={styles.input}
          value={pw.confirm}
          secureTextEntry
          onChangeText={(v) => setPw({ ...pw, confirm: v })}
          placeholder="تأكيد كلمة المرور الجديدة"
          accessibilityLabel="تأكيد كلمة المرور الجديدة"
        />
        <Button
          title="تغيير كلمة المرور"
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
        <Button
          title="خروج"
          onPress={() => {
            void api.logout().then(() => {
              setMustChange(false);
              setSignedIn(false);
            });
          }}
        />
        <Text>{message}</Text>
      </SafeAreaView>
    );

  const capture = async (which: 'product' | 'barcode'): Promise<void> => {
    // base64 يعطينا البايتات الفعلية فنرسلها كما هي (إرسال Blob من المسار أنتج ملفاً مرفوضاً 415 على الجهاز).
    // base64 gives us the real bytes to send as-is (sending a Blob from the path produced a file rejected with 415 on the device).
    const shot = await shotCamera.current?.takePictureAsync({ quality: 0.6, base64: true });
    if (shot?.base64) photoData.current.set(shot.uri, shot.base64);
    if (shot) setPhotos((p) => ({ ...p, [which]: { uri: shot.uri, mime: 'image/jpeg' } }));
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

  if (registering && lastUnknown)
    return (
      <SafeAreaView style={styles.page}>
        <Text>{`تسجيل مادة غير معرّفة: ${lastUnknown}`}</Text>
        <TextInput
          style={styles.input}
          value={reg.name}
          onChangeText={(v) => setReg({ ...reg, name: v })}
          placeholder="الاسم"
          accessibilityLabel="الاسم"
        />
        <TextInput
          style={styles.input}
          value={reg.price}
          keyboardType="decimal-pad"
          onChangeText={(v) => setReg({ ...reg, price: v })}
          placeholder="السعر (اختياري)"
          accessibilityLabel="السعر"
        />
        <TextInput
          style={styles.input}
          value={reg.note}
          onChangeText={(v) => setReg({ ...reg, note: v })}
          placeholder="ملاحظة (اختياري)"
          accessibilityLabel="ملاحظة"
        />
        {permission?.granted && <CameraView ref={shotCamera} style={styles.photo} />}
        <Button
          title={photos.product ? 'صورة المنتج ✔ (أعد الالتقاط)' : 'التقاط صورة المنتج'}
          onPress={() => {
            capture('product').catch((e: Error) => setMessage(e.message));
          }}
        />
        <Button
          title={photos.barcode ? 'صورة الباركود ✔ (أعد الالتقاط)' : 'التقاط صورة الباركود'}
          onPress={() => {
            capture('barcode').catch((e: Error) => setMessage(e.message));
          }}
        />
        <Button
          title={sending ? 'جارٍ الإرسال…' : 'إرسال للمراجعة'}
          disabled={sending}
          onPress={() => {
            sendUnknown().catch((e: Error) => setMessage(e.message));
          }}
        />
        <Text>{message}</Text>
        <Button title="رجوع" onPress={() => setRegistering(false)} />
      </SafeAreaView>
    );

  if (showMine)
    return (
      <SafeAreaView style={styles.page}>
        <Text>{`عدّاتي: ${mine.length}`}</Text>
        <FlatList
          data={describeMyCounts(mine)}
          keyExtractor={(r) => r.id}
          ListEmptyComponent={<Text>لا عدّات لك في هذه المهمة</Text>}
          renderItem={({ item: r }) => (
            <View style={styles.row}>
              <Text>
                {r.itemName ?? r.barcode} × {r.quantity}
                {r.unitName ? ` ${r.unitName}` : ''}
                {r.voided ? ' · مُبطَلة' : ''}
              </Text>
              {r.canVoid && confirmVoid !== r.id && (
                <Button title="إبطال" onPress={() => setConfirmVoid(r.id)} />
              )}
              {r.canVoid && confirmVoid === r.id && (
                <>
                  <Text>تأكيد إبطال هذه العدّة؟</Text>
                  <Button
                    title="نعم، أبطل"
                    onPress={() => {
                      void doVoid(r.id);
                    }}
                  />
                  <Button title="تراجع" onPress={() => setConfirmVoid(null)} />
                </>
              )}
            </View>
          )}
        />
        <Text>{message}</Text>
        <Button
          title="رجوع"
          onPress={() => {
            setConfirmVoid(null);
            setShowMine(false);
          }}
        />
      </SafeAreaView>
    );

  if (showQueue)
    return (
      <SafeAreaView style={styles.page}>
        <Text>{`الطابور: ${queue.length} عملية`}</Text>
        <FlatList
          data={describeQueue(queue)}
          keyExtractor={(r) => r.id}
          ListEmptyComponent={<Text>لا عمليات معلّقة</Text>}
          renderItem={({ item: r }) => (
            <View style={styles.row}>
              <Text>
                {r.barcode} × {r.quantity} · {r.state === 'failed' ? 'فشل' : 'بانتظار الإرسال'}
                {r.reason ? ` (${r.reason})` : ''}
              </Text>
              {r.state === 'failed' && (
                <Button
                  title="تجاهل"
                  onPress={() => {
                    void discardFailedOp(AsyncStorage, r.id).then(setQueue);
                  }}
                />
              )}
            </View>
          )}
        />
        <Button
          title="مزامنة"
          onPress={() => {
            sync().catch((e: Error) => setMessage(`خطأ: ${e.message}`));
          }}
        />
        <Button
          title="إعادة محاولة الفاشل"
          onPress={() => {
            void retryFailedOps(AsyncStorage, Date.now()).then(setQueue);
          }}
        />
        <Text>{message}</Text>
        <Button title="رجوع" onPress={() => setShowQueue(false)} />
      </SafeAreaView>
    );

  if (!task)
    return (
      <SafeAreaView style={styles.page}>
        <Text>اختر مهمة الجرد</Text>
        {tasks.map((t) => (
          <Button
            key={t.id}
            title={`#${t.taskNo} ${t.title}`}
            onPress={() => {
              void chooseTask(t);
            }}
          />
        ))}
        <Button
          title="تحديث"
          onPress={() => {
            loadTasks().catch((e: Error) => setMessage(e.message));
          }}
        />
        <Text>{message}</Text>
      </SafeAreaView>
    );

  return (
    <SafeAreaView style={styles.screen}>
      <View style={styles.header}>
        <Text style={styles.taskTitle} numberOfLines={1}>
          #{task.taskNo} {task.title}
        </Text>
        <Text style={styles.stat}>{`ممسوح: ${scanned} · بانتظار الإرسال: ${queue.length}`}</Text>
      </View>
      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        <View style={styles.cameraBox}>
          {permission?.granted ? (
            <CameraView
              style={styles.camera}
              barcodeScannerSettings={{ barcodeTypes: ['ean13', 'ean8', 'upc_a', 'code128', 'qr'] }}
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
        {recent.length > 0 && (
          <View style={styles.recents}>
            <Text style={styles.recountsTitle}>{`آخر ما جُرد (${recent.length})`}</Text>
            {recent.map((r) => {
              const queued = queue.some((q) => q.id === r.id);
              const open = editing?.id === r.id;
              return (
                <View key={r.id} style={styles.recentRow}>
                  <View style={styles.recentMain}>
                    <Text style={styles.recentName} numberOfLines={1}>
                      {r.name ?? r.barcode}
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
  page: { flex: 1, padding: 16, gap: 8 },
  center: { flex: 1, textAlign: 'center', marginTop: 80 },
  input: { borderWidth: 1, borderRadius: 6, padding: 10 },
  camera: { height: 300 },
  photo: { height: 220 },
  row: { paddingVertical: 6, gap: 4 },
  screen: { flex: 1, padding: 12, gap: 10, backgroundColor: colors.page },
  header: { gap: 2 },
  taskTitle: { fontSize: 18, fontWeight: '700', color: colors.text },
  stat: { fontSize: 14, color: colors.muted },
  cameraBox: { height: 260, borderRadius: 16, overflow: 'hidden', backgroundColor: '#000' },
  cameraOff: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 16 },
  frame: {
    position: 'absolute',
    top: '20%',
    bottom: '20%',
    start: '10%',
    end: '10%',
    borderWidth: 3,
    borderColor: '#ffffffcc',
    borderRadius: 14,
  },
  outcome: { borderRadius: 16, padding: 14, minHeight: 84, justifyContent: 'center', gap: 2 },
  outcomeTitle: { fontSize: 24, fontWeight: '800', color: '#ffffff' },
  outcomeDetail: { fontSize: 16, color: '#ffffff' },
  qtyRow: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  qtyInput: {
    flex: 1,
    minHeight: 48,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    backgroundColor: colors.surface,
    textAlign: 'center',
    fontSize: 22,
    fontWeight: '700',
  },
  status: { color: colors.muted },
  recounts: { backgroundColor: colors.surface, borderRadius: 12, padding: 10, gap: 4 },
  recountsTitle: { fontWeight: '700', color: colors.text },
  recountRow: { color: colors.text },
  row2: { flexDirection: 'row', gap: 8 },
  scroll: { gap: 10, paddingBottom: 24 },
  recents: { backgroundColor: colors.surface, borderRadius: 12, padding: 10, gap: 8 },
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
    borderRadius: 12,
    textAlign: 'center',
    fontSize: 18,
  },
});
