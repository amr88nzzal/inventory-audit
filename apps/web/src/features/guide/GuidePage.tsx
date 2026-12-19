import {
  Accordion,
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  Group,
  Progress,
  SegmentedControl,
  Stack,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { GUIDE_STEPS, filterGuideFaq, filterGuideSteps } from '@inventory/shared';
import type { GuideRole } from '@inventory/shared';
import { Link } from '@tanstack/react-router';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { usePermission } from '../../auth/AuthProvider';
import { Icon } from '../../components/icons';
import { InstallAppButton } from '../../components/InstallAppButton';
import type { IconName } from '../../components/icons';

// تقدم القراءة محفوظ على الجهاز لكل دور. Reading progress is kept on-device per role.
const progressKey = (role: GuideRole): string => `inventory.guide.done.${role}`;
const loadDone = (role: GuideRole): ReadonlySet<string> => {
  try {
    const raw = localStorage.getItem(progressKey(role));
    return new Set(raw ? (JSON.parse(raw) as string[]) : []);
  } catch {
    return new Set();
  }
};
const saveDone = (role: GuideRole, done: ReadonlySet<string>): void => {
  try {
    localStorage.setItem(progressKey(role), JSON.stringify([...done]));
  } catch {
    // لا بأس: التقدم ترف لا بيانات عمل. Fine: progress is a nicety, not work data.
  }
};

// شاشة الشروحات: رحلة خطوة بخطوة للمدير والموظف، بحث وتقدم وطي وأسئلة شائعة.
// The guide screen: a step-by-step journey for manager and employee, with search, progress, folding and FAQ.
export const GuidePage = () => {
  const { t, i18n } = useTranslation();
  const lang = i18n.language === 'en' ? 'en' : 'ar';
  // الافتراضي دور المستخدم: من يرى الكل أو يغلق/ينشئ مدير، وغيره موظف عدّاد.
  // Default to the user's role: read_all or close/create means manager, otherwise counter.
  const seeAll = usePermission('inventory.task.read_all');
  const canClose = usePermission('inventory.task.close');
  const canCreate = usePermission('inventory.task.create');
  const [role, setRole] = useState<GuideRole>(
    seeAll || canClose || canCreate ? 'manager' : 'employee',
  );
  const [query, setQuery] = useState('');
  const [doneByRole, setDoneByRole] = useState<Record<GuideRole, ReadonlySet<string>>>(() => ({
    manager: loadDone('manager'),
    employee: loadDone('employee'),
  }));
  const steps = useMemo(() => filterGuideSteps(role, query), [role, query]);
  const faq = useMemo(() => filterGuideFaq(query), [query]);
  const all = GUIDE_STEPS[role];
  const done = doneByRole[role];
  const doneCount = all.filter((s) => done.has(s.id)).length;

  const toggleDone = (id: string, checked: boolean): void => {
    const next = new Set(done);
    if (checked) next.add(id);
    else next.delete(id);
    saveDone(role, next);
    setDoneByRole((prev) => ({ ...prev, [role]: next }));
  };

  return (
    <Stack gap="lg" maw={860} mx="auto">
      <Stack gap={4}>
        <Title order={1} size="h2">
          {t('guide.title')}
        </Title>
        <Text c="dimmed">{t('guide.subtitle')}</Text>
      </Stack>
      <InstallAppButton persistent />
      <SegmentedControl
        fullWidth
        size="md"
        aria-label={t('guide.title')}
        value={role}
        onChange={(v) => setRole(v === 'manager' ? 'manager' : 'employee')}
        data={[
          { value: 'manager', label: t('guide.manager') },
          { value: 'employee', label: t('guide.employee') },
        ]}
      />
      <TextInput
        size="md"
        placeholder={t('guide.search')}
        aria-label={t('guide.search')}
        value={query}
        onChange={(e) => setQuery(e.currentTarget.value)}
      />
      <Card withBorder radius="lg" p="md">
        <Group justify="space-between" mb="xs">
          <Text fw={700}>{t('guide.progress', { done: doneCount, total: all.length })}</Text>
          {doneCount > 0 && (
            <Button
              variant="subtle"
              size="xs"
              onClick={() => {
                saveDone(role, new Set());
                setDoneByRole((prev) => ({ ...prev, [role]: new Set() }));
              }}
            >
              {t('guide.reset')}
            </Button>
          )}
        </Group>
        <Progress
          value={all.length === 0 ? 0 : (doneCount / all.length) * 100}
          color="brand"
          size="lg"
          radius="xl"
          aria-label={t('guide.progress', { done: doneCount, total: all.length })}
        />
      </Card>
      {steps.length === 0 && faq.length === 0 ? (
        <Alert color="gray">{t('guide.noResults')}</Alert>
      ) : (
        <Accordion
          multiple
          defaultValue={steps.length > 0 ? [steps[0]!.id] : []}
          key={`${role}-${query}`}
          variant="separated"
          radius="lg"
        >
          {steps.map((s) => {
            const n = all.findIndex((x) => x.id === s.id) + 1;
            const isDone = done.has(s.id);
            return (
              <Accordion.Item key={s.id} value={s.id}>
                <Accordion.Control
                  icon={
                    <span
                      aria-hidden="true"
                      style={{
                        display: 'inline-flex',
                        padding: 8,
                        borderRadius: 12,
                        color: isDone ? '#fff' : 'var(--mantine-color-brand-7)',
                        background: isDone
                          ? 'var(--mantine-color-brand-6)'
                          : 'var(--mantine-color-brand-0)',
                      }}
                    >
                      <Icon name={(isDone ? 'check' : s.icon) as IconName} size={22} />
                    </span>
                  }
                >
                  <Group gap="sm" wrap="nowrap">
                    <Badge color="yellow" variant="light">
                      {t('guide.step', { n })}
                    </Badge>
                    <Text fw={700}>{s.title[lang]}</Text>
                  </Group>
                </Accordion.Control>
                <Accordion.Panel>
                  <Stack gap="sm">
                    <Text>{s.body[lang]}</Text>
                    {s.tip && (
                      <Alert color="yellow" variant="light">
                        {s.tip[lang]}
                      </Alert>
                    )}
                    <Group justify="space-between">
                      <Checkbox
                        size="md"
                        label={t('guide.done')}
                        checked={isDone}
                        onChange={(e) => toggleDone(s.id, e.currentTarget.checked)}
                      />
                      {s.to && s.action && (
                        <Button component={Link} to={s.to} variant="light" color="brand">
                          {s.action[lang]}
                        </Button>
                      )}
                    </Group>
                  </Stack>
                </Accordion.Panel>
              </Accordion.Item>
            );
          })}
        </Accordion>
      )}
      {faq.length > 0 && (
        <Stack gap="sm">
          <Title order={2} size="h3">
            {t('guide.faq')}
          </Title>
          <Accordion variant="separated" radius="lg">
            {faq.map((f) => (
              <Accordion.Item key={f.id} value={f.id}>
                <Accordion.Control>
                  <Text fw={700}>{f.question[lang]}</Text>
                </Accordion.Control>
                <Accordion.Panel>
                  <Text>{f.answer[lang]}</Text>
                </Accordion.Panel>
              </Accordion.Item>
            ))}
          </Accordion>
        </Stack>
      )}
    </Stack>
  );
};
