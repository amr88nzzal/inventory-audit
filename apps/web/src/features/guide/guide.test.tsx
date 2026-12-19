import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { fakeServer, ok, renderApp, user } from '../../test/helpers';

const session = (permissions: string[]) =>
  fakeServer({
    'POST /auth/refresh': () => ok({ accessToken: 'tok' }),
    'GET /auth/me': () => ok(user()),
    'GET /permissions/mine': () => ok({ permissions }),
  });

describe('guide screen', () => {
  beforeEach(() => localStorage.clear());

  it('opens on the employee journey for a counter and switches to manager', async () => {
    session(['inventory.task.read', 'inventory.task.scan']);
    await renderApp('/guide');
    expect(await screen.findByText('شروحات المشروع خطوة بخطوة')).toBeInTheDocument();
    expect(screen.getByText('فتح مهمتك')).toBeInTheDocument();
    expect(screen.queryByText('إنشاء مهمة الجرد ونطاقها')).not.toBeInTheDocument();
    await userEvent.click(screen.getByText('المدير / المشرف'));
    expect(await screen.findByText('إنشاء مهمة الجرد ونطاقها')).toBeInTheDocument();
    expect(screen.getByText('أسئلة شائعة')).toBeInTheDocument();
  });

  it('opens on the manager journey for a supervisor', async () => {
    session(['inventory.task.read', 'inventory.task.read_all']);
    await renderApp('/guide');
    expect(await screen.findByText('إنشاء مهمة الجرد ونطاقها')).toBeInTheDocument();
  });

  it('searches steps and FAQ with Arabic normalization', async () => {
    session(['inventory.task.read', 'inventory.task.scan']);
    await renderApp('/guide');
    await screen.findByText('فتح مهمتك');
    await userEvent.type(screen.getByLabelText('ابحث في الشروحات…'), 'تالف صوره');
    expect(await screen.findByText('تسجيل التالف بصورة')).toBeInTheDocument();
    expect(screen.queryByText('فتح مهمتك')).not.toBeInTheDocument();
  });

  it('tracks done steps in progress and persists them on device', async () => {
    session(['inventory.task.read', 'inventory.task.scan']);
    await renderApp('/guide');
    await screen.findByText('تسجيل الدخول');
    expect(screen.getByText(/أنجزت 0 من/)).toBeInTheDocument();
    await userEvent.click(screen.getAllByLabelText('أنجزتها')[0]!);
    expect(await screen.findByText(/أنجزت 1 من/)).toBeInTheDocument();
    expect(localStorage.getItem('inventory.guide.done.employee')).toContain('e-sign-in');
  });

  it('is reachable from navigation for every role', async () => {
    session(['inventory.task.read']);
    await renderApp('/guide');
    await screen.findByText('شروحات المشروع خطوة بخطوة');
    expect(screen.getAllByRole('link', { name: /الشروحات/ }).length).toBeGreaterThan(0);
  });
});
