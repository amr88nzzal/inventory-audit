import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { ApiClient } from './api';
import { colors } from './theme';
import { Btn, Card, Field, Notice, Screen } from './ui';

export interface UnitTemplate {
  id: string;
  name: string;
  defaultFactor: string;
  description: string | null;
  itemCount: number;
  version: number;
}

// شاشة الوحدات على الموبايل: قوالب الشركة (كرتونة ×12، صندوق ×24) عرضاً وإنشاءً وحذفاً؛
// التطبيق على صنف وتسجيل باركود الصندوق من الويب وبطاقة الصنف.
// The mobile Units screen: company templates (carton ×12, box ×24) listed, created and
// deleted; applying to an item and registering the box barcode happen on web / the item card.
export const UnitsScreen = ({ api, onBack }: { api: ApiClient; onBack: () => void }) => {
  const [rows, setRows] = useState<UnitTemplate[]>([]);
  const [name, setName] = useState('');
  const [factor, setFactor] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const load = async (): Promise<void> => {
    setRows(await api.get<UnitTemplate[]>('/unit-templates'));
  };
  useEffect(() => {
    load().catch((e: Error) => setMessage(e.message));
  }, []);

  const create = async (): Promise<void> => {
    setMessage('');
    if (name.trim() === '' || !(Number(factor) > 1)) {
      setMessage('أدخل اسم الوحدة ومعاملاً أكبر من 1');
      return;
    }
    setBusy(true);
    try {
      await api.post('/unit-templates', { name: name.trim(), defaultFactor: factor.trim() });
      setName('');
      setFactor('');
      await load();
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const remove = async (id: string): Promise<void> => {
    setBusy(true);
    try {
      await api.del(`/unit-templates/${id}`);
      await load();
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen
      title="الوحدات"
      subtitle="قوالب وحدات الشركة؛ التطبيق على صنف وتسجيل باركود الصندوق من بطاقة الصنف"
    >
      {rows.length === 0 ? (
        <Card>
          <Text style={styles.sub}>لا قوالب وحدات بعد. أنشئ أول قالب مثل «كرتونة» بمعامل 12.</Text>
        </Card>
      ) : (
        rows.map((u) => (
          <Card key={u.id}>
            <View style={styles.line}>
              <Text style={styles.name}>{u.name}</Text>
              <Text style={styles.factor}>{`×${u.defaultFactor}`}</Text>
            </View>
            {u.description ? <Text style={styles.sub}>{u.description}</Text> : null}
            <Text style={styles.sub}>{`يستعمله ${u.itemCount} صنف`}</Text>
            <Btn
              title="حذف القالب"
              variant="danger"
              disabled={busy}
              onPress={() => void remove(u.id)}
            />
          </Card>
        ))
      )}
      <Card>
        <Text style={styles.name}>قالب وحدة جديد</Text>
        <Field label="اسم الوحدة" value={name} onChangeText={setName} placeholder="كرتونة" />
        <Field
          label="المعامل الافتراضي بالنسبة للوحدة الأساسية"
          value={factor}
          onChangeText={setFactor}
          placeholder="12"
          keyboardType="decimal-pad"
        />
        <Btn title="إضافة قالب" variant="primary" disabled={busy} onPress={() => void create()} />
      </Card>
      <Notice tone="error" text={message} />
      <Btn title="رجوع" variant="ghost" onPress={onBack} />
    </Screen>
  );
};

const styles = StyleSheet.create({
  line: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  name: { fontSize: 17, fontWeight: '700', color: colors.text },
  factor: { fontSize: 17, fontWeight: '700', color: colors.primary },
  sub: { fontSize: 14, color: colors.muted },
});
