import { MantineProvider } from '@mantine/core';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setupI18n } from '../i18n';
import { InstallAppButton } from './InstallAppButton';

const renderButton = async (persistent = false) => {
  const i18n = await setupI18n();
  return render(
    <I18nextProvider i18n={i18n}>
      <MantineProvider>
        <InstallAppButton persistent={persistent} />
      </MantineProvider>
    </I18nextProvider>,
  );
};

describe('InstallAppButton', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.restoreAllMocks();
  });

  it('is visible even when the browser never offers installation (Brave)', async () => {
    await renderButton();
    const button = screen.getByRole('button', { name: /تثبيت التطبيق/ });
    fireEvent.click(button);
    expect(await screen.findByText(/قائمة المتصفح/)).toBeTruthy();
    expect(screen.getByText(/إضافة إلى الشاشة الرئيسية/)).toBeTruthy();
  });

  it('prompts directly when beforeinstallprompt is available', async () => {
    await renderButton();
    const prompt = vi.fn(async () => undefined);
    const event = new Event('beforeinstallprompt') as Event & {
      prompt: () => Promise<void>;
      userChoice: Promise<{ outcome: 'accepted' }>;
    };
    event.prompt = prompt;
    event.userChoice = Promise.resolve({ outcome: 'accepted' as const });
    fireEvent(window, event);
    fireEvent.click(screen.getByRole('button', { name: /تثبيت التطبيق/ }));
    await waitFor(() => expect(prompt).toHaveBeenCalledOnce());
  });

  it('dismissing hides it for the session only, and the guide copy stays reachable', async () => {
    const first = await renderButton();
    fireEvent.click(screen.getByRole('button', { name: 'ليس الآن' }));
    expect(screen.queryByRole('button', { name: /تثبيت التطبيق/ })).toBeNull();
    expect(sessionStorage.getItem('inventory.pwa-install-dismissed')).toBe('1');
    expect(localStorage.getItem('inventory.pwa-install-dismissed')).toBeNull();
    first.unmount();
    await renderButton(true);
    expect(screen.getByRole('button', { name: /تثبيت التطبيق/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'ليس الآن' })).toBeNull();
  });

  it('stays hidden when already running installed (standalone)', async () => {
    vi.spyOn(window, 'matchMedia').mockImplementation(
      (query: string) =>
        ({
          matches: query.includes('standalone'),
          media: query,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
          addListener: vi.fn(),
          removeListener: vi.fn(),
          dispatchEvent: vi.fn(),
          onchange: null,
        }) as MediaQueryList,
    );
    await renderButton(true);
    expect(screen.queryByRole('button', { name: /تثبيت التطبيق/ })).toBeNull();
  });
});
