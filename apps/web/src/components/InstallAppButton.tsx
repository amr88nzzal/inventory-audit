import { Button, Stack, Text } from '@mantine/core';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isIos, isStandalone } from '../pwa';
import type { BeforeInstallPromptEvent } from '../pwa';
import { Icon } from './icons';

const DISMISSED_KEY = 'inventory.pwa-install-dismissed';

// زر تثبيت التطبيق في القائمة الجانبية: يظهر فقط عند قابلية التثبيت فلا يزعج شاشة العدّ،
// وعلى آيفون يعرض الإرشاد اليدوي. Install button in the sidebar: shown only when installable
// so it never disturbs the counting screen; on iPhone it shows the manual guidance.
export const InstallAppButton = () => {
  const { t } = useTranslation();
  const [promptEvent, setPromptEvent] = useState<BeforeInstallPromptEvent | null>(null);
  const [installed, setInstalled] = useState(isStandalone);
  const [dismissed, setDismissed] = useState(() => localStorage.getItem(DISMISSED_KEY) === '1');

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
  const showIosHint = !promptEvent && isIos();
  if (!promptEvent && !showIosHint) return null;

  const dismiss = (): void => {
    localStorage.setItem(DISMISSED_KEY, '1');
    setDismissed(true);
  };

  const install = async (): Promise<void> => {
    if (!promptEvent) return;
    await promptEvent.prompt();
    const choice = await promptEvent.userChoice;
    if (choice.outcome === 'accepted') setInstalled(true);
    setPromptEvent(null);
  };

  return (
    <Stack gap="xs" mt="md">
      {promptEvent ? (
        <Button
          variant="light"
          color="brand"
          leftSection={<Icon name="download" size={18} />}
          onClick={() => void install()}
        >
          {t('pwa.install')}
        </Button>
      ) : (
        <Text size="sm" c="dimmed">
          {t('pwa.iosHint')}
        </Text>
      )}
      <Button variant="subtle" color="gray" size="xs" onClick={dismiss}>
        {t('pwa.dismiss')}
      </Button>
    </Stack>
  );
};
