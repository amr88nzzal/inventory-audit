import { Alert, Button, Card, Group, Stack, Text } from '@mantine/core';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isIos, isStandalone } from '../pwa';
import type { BeforeInstallPromptEvent } from '../pwa';
import { Icon } from './icons';

const DISMISSED_KEY = 'inventory.pwa-install-dismissed';

// بطاقة تثبيت التطبيق ظاهرة دائمًا ما لم يعمل مثبّتًا أصلًا؛ بعض المتصفحات
// (Brave مثلًا) لا تطلق beforeinstallprompt فلا يجوز ربط الظهور به. «ليس الآن»
// يخفي البطاقة لجلسة المتصفح فقط، ونسخة الشروحات (persistent) تبقى متاحة دائمًا.
// Always-visible install card unless already installed; some browsers (Brave)
// never fire beforeinstallprompt, so visibility must not depend on it. "Not now"
// hides it for the browser session only; the guide copy stays reachable.
export const InstallAppButton = ({ persistent = false }: { persistent?: boolean }) => {
  const { t } = useTranslation();
  const [promptEvent, setPromptEvent] = useState<BeforeInstallPromptEvent | null>(null);
  const [installed, setInstalled] = useState(isStandalone);
  const [showHint, setShowHint] = useState(false);
  const [dismissed, setDismissed] = useState(
    () => !persistent && sessionStorage.getItem(DISMISSED_KEY) === '1',
  );

  useEffect(() => {
    const onPrompt = (event: Event): void => {
      event.preventDefault();
      setPromptEvent(event as BeforeInstallPromptEvent);
    };
    const onInstalled = (): void => setInstalled(true);
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  if (installed || dismissed) return null;

  const dismiss = (): void => {
    sessionStorage.setItem(DISMISSED_KEY, '1');
    setDismissed(true);
  };

  const install = async (): Promise<void> => {
    if (!promptEvent) {
      setShowHint(true);
      return;
    }
    await promptEvent.prompt();
    const choice = await promptEvent.userChoice;
    if (choice.outcome === 'accepted') setInstalled(true);
    else setShowHint(true);
    setPromptEvent(null);
  };

  return (
    <Card withBorder radius="lg" p="md" mb="md">
      <Stack gap="sm">
        <Group justify="space-between" wrap="wrap" gap="sm">
          <Stack gap={2}>
            <Text fw={800}>{t('pwa.title')}</Text>
            <Text size="sm" c="dimmed">
              {t('pwa.subtitle')}
            </Text>
          </Stack>
          <Group gap="xs" wrap="nowrap">
            <Button
              color="brand"
              leftSection={<Icon name="download" size={18} />}
              onClick={() => void install()}
              style={{ minHeight: 44 }}
            >
              {t('pwa.install')}
            </Button>
            {!persistent && (
              <Button variant="subtle" color="gray" onClick={dismiss} style={{ minHeight: 44 }}>
                {t('pwa.dismiss')}
              </Button>
            )}
          </Group>
        </Group>
        {showHint && (
          <Alert color="brand" variant="light">
            {t(isIos() ? 'pwa.iosHint' : 'pwa.androidHint')}
          </Alert>
        )}
      </Stack>
    </Card>
  );
};
