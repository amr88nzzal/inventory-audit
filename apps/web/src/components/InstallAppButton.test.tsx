import { MantineProvider } from '@mantine/core';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setupI18n } from '../i18n';
import { InstallAppButton } from './InstallAppButton';

const renderButton = async () => {
  const i18n = await setupI18n();
  return render(
    <I18nextProvider i18n={i18n}>
      <MantineProvider>
        <InstallAppButton />
      </MantineProvider>
    </I18nextProvider>,
  );
};

describe('InstallAppButton', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('stays hidden until the browser offers installation', async () => {
    await renderButton();
    expect(screen.queryByRole('button', { name: /تثبيت التطبيق/ })).toBeNull();
  });

  it('shows the install button on beforeinstallprompt and prompts on click', async () => {
    await renderButton();
    const prompt = vi.fn(async () => undefined);
    const event = new Event('beforeinstallprompt') as Event & {
      prompt: () => Promise<void>;
      userChoice: Promise<{ outcome: 'accepted' }>;
    };
    event.prompt = prompt;
    event.userChoice = Promise.resolve({ outcome: 'accepted' as const });
    fireEvent(window, event);
    const button = await screen.findByRole('button', { name: /تثبيت التطبيق/ });
    fireEvent.click(button);
    await waitFor(() => expect(prompt).toHaveBeenCalledOnce());
  });

  it('dismissing hides it permanently on this device', async () => {
    await renderButton();
    const event = new Event('beforeinstallprompt') as Event & {
      prompt: () => Promise<void>;
      userChoice: Promise<{ outcome: 'dismissed' }>;
    };
    event.prompt = async () => undefined;
    event.userChoice = Promise.resolve({ outcome: 'dismissed' as const });
    fireEvent(window, event);
    fireEvent.click(await screen.findByRole('button', { name: 'ليس الآن' }));
    expect(screen.queryByRole('button', { name: /تثبيت التطبيق/ })).toBeNull();
    expect(localStorage.getItem('inventory.pwa-install-dismissed')).toBe('1');
  });
});
