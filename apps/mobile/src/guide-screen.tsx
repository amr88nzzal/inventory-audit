import AsyncStorage from '@react-native-async-storage/async-storage';
import { GUIDE_STEPS, filterGuideFaq, filterGuideSteps } from '@inventory/shared';
import type { GuideRole } from '@inventory/shared';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { guideProgressKey, parseGuideDone } from './guide-progress';
import { colors } from './theme';
import { Btn, Card, Field, Screen } from './ui';

// شاشة الشروحات على الموبايل: نفس محتوى الويب، تبويبا دور وبحث وتقدم وطي وأسئلة شائعة.
// The mobile guide screen: the same content as web, role tabs, search, progress, folding and FAQ.
export const GuideScreen = ({ onBack }: { onBack: () => void }) => {
  const [role, setRole] = useState<GuideRole>('employee');
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<string | null>(GUIDE_STEPS.employee[0]?.id ?? null);
  const [doneByRole, setDoneByRole] = useState<Record<GuideRole, ReadonlySet<string>>>({
    manager: new Set(),
    employee: new Set(),
  });

  useEffect(() => {
    let alive = true;
    void (async () => {
      const [manager, employee] = await Promise.all([
        AsyncStorage.getItem(guideProgressKey('manager')).catch(() => null),
        AsyncStorage.getItem(guideProgressKey('employee')).catch(() => null),
      ]);
      if (alive)
        setDoneByRole({ manager: parseGuideDone(manager), employee: parseGuideDone(employee) });
    })();
    return () => {
      alive = false;
    };
  }, []);

  const all = GUIDE_STEPS[role];
  const steps = filterGuideSteps(role, query);
  const faq = filterGuideFaq(query);
  const done = doneByRole[role];
  const doneCount = all.filter((s) => done.has(s.id)).length;

  const toggleDone = (id: string): void => {
    const next = new Set(done);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setDoneByRole((prev) => ({ ...prev, [role]: next }));
    void AsyncStorage.setItem(guideProgressKey(role), JSON.stringify([...next])).catch(
      () => undefined,
    );
  };

  return (
    <Screen title="الشروحات" subtitle="رحلة خطوة بخطوة للمدير والموظف">
      <View style={styles.tabs}>
        <Btn
          title="الموظف / العدّاد"
          variant={role === 'employee' ? 'primary' : 'secondary'}
          flex
          onPress={() => setRole('employee')}
        />
        <Btn
          title="المدير / المشرف"
          variant={role === 'manager' ? 'primary' : 'secondary'}
          flex
          onPress={() => setRole('manager')}
        />
      </View>
      <Field label="ابحث في الشروحات" value={query} onChangeText={setQuery} />
      <Card>
        <Text style={styles.progressText}>{`أنجزت ${doneCount} من ${all.length} خطوة`}</Text>
        <View style={styles.track}>
          <View
            style={[
              styles.fill,
              { width: `${all.length === 0 ? 0 : (doneCount / all.length) * 100}%` },
            ]}
          />
        </View>
      </Card>
      {steps.length === 0 && faq.length === 0 ? (
        <Text style={styles.muted}>لا نتائج مطابقة لبحثك</Text>
      ) : null}
      {steps.map((s) => {
        const n = all.findIndex((x) => x.id === s.id) + 1;
        const isOpen = open === s.id;
        const isDone = done.has(s.id);
        return (
          <Card key={s.id}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${n}. ${s.title.ar}`}
              onPress={() => setOpen(isOpen ? null : s.id)}
              style={styles.head}
            >
              <Text style={[styles.badge, isDone ? styles.badgeDone : null]}>
                {isDone ? '✓' : n}
              </Text>
              <Text style={styles.stepTitle}>{s.title.ar}</Text>
              <Text style={styles.chevron}>{isOpen ? '▾' : '◂'}</Text>
            </Pressable>
            {isOpen ? (
              <>
                <Text style={styles.body}>{s.body.ar}</Text>
                {s.tip ? <Text style={styles.tip}>{s.tip.ar}</Text> : null}
                <Btn
                  title={isDone ? '✓ أنجزتها' : 'علّمها منجزة'}
                  variant={isDone ? 'primary' : 'secondary'}
                  onPress={() => toggleDone(s.id)}
                />
              </>
            ) : null}
          </Card>
        );
      })}
      {faq.length > 0 ? <Text style={styles.faqTitle}>أسئلة شائعة</Text> : null}
      {faq.map((f) => (
        <Card key={f.id}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={f.question.ar}
            onPress={() => setOpen(open === f.id ? null : f.id)}
          >
            <Text style={styles.stepTitle}>{f.question.ar}</Text>
          </Pressable>
          {open === f.id ? <Text style={styles.body}>{f.answer.ar}</Text> : null}
        </Card>
      ))}
      <Btn title="رجوع" variant="ghost" onPress={onBack} />
    </Screen>
  );
};

const styles = StyleSheet.create({
  tabs: { flexDirection: 'row', gap: 10 },
  progressText: { fontSize: 16, fontWeight: '700', color: colors.text },
  track: { height: 12, borderRadius: 999, backgroundColor: colors.border, overflow: 'hidden' },
  fill: { height: '100%', borderRadius: 999, backgroundColor: colors.primary },
  head: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48 },
  badge: {
    minWidth: 36,
    textAlign: 'center',
    paddingVertical: 6,
    borderRadius: 999,
    overflow: 'hidden',
    backgroundColor: '#fdf3d7',
    color: '#8a6100',
    fontWeight: '800',
    fontSize: 16,
  },
  badgeDone: { backgroundColor: colors.primary, color: '#ffffff' },
  stepTitle: { flex: 1, fontSize: 17, fontWeight: '800', color: colors.text },
  chevron: { fontSize: 18, color: colors.muted },
  body: { fontSize: 16, lineHeight: 24, color: colors.text },
  tip: {
    fontSize: 15,
    lineHeight: 22,
    color: '#8a6100',
    backgroundColor: '#fdf3d7',
    borderRadius: 12,
    padding: 10,
    overflow: 'hidden',
  },
  faqTitle: { fontSize: 20, fontWeight: '800', color: colors.primaryDark },
  muted: { fontSize: 16, color: colors.muted },
});
