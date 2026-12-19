import { loginSchema } from '@inventory/shared';
import { zodResolver } from '@hookform/resolvers/zod';
import { Alert, Button, Paper, PasswordInput, Stack, Text, TextInput, Title } from '@mantine/core';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import type { z } from 'zod';
import { useTranslation } from 'react-i18next';
import { errorKey } from '../api/errors';
import { useAuth } from '../auth/AuthProvider';
import { BrandMark, Icon } from '../components/icons';
import type { IconName } from '../components/icons';

type Values = z.input<typeof loginSchema>;

const ERRORS = {
  INVALID_CREDENTIALS: 'login.invalidCredentials',
  ACCOUNT_LOCKED: 'login.locked',
  RATE_LIMITED: 'login.tooMany',
};

const FEATURES: { icon: IconName; key: string }[] = [
  { icon: 'scan', key: 'login.featureScan' },
  { icon: 'shield', key: 'login.featureBlind' },
  { icon: 'chart', key: 'login.featureReports' },
];

// دخول مقسوم: لوحة هوية زمردية تعرّف بالمنتج، وبطاقة نموذج كبيرة الحقول. Split sign-in: an emerald identity panel beside a large-field form card.
export const LoginPage = () => {
  const { t } = useTranslation();
  const { login, state } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const remembered = state.status === 'authed' ? state.companyCode : '';
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<Values>({
    resolver: zodResolver(loginSchema),
    defaultValues: { companyCode: remembered, username: '', password: '' },
  });

  const submit = handleSubmit(async (values) => {
    setError(null);
    try {
      await login({
        companyCode: values.companyCode.trim().toLowerCase(),
        username: values.username.trim(),
        password: values.password,
      });
    } catch (e) {
      setError(errorKey(e, ERRORS));
    }
  });

  return (
    <main className="login-shell">
      <section className="login-hero">
        <span className="brand-mark" aria-hidden="true" style={{ width: 56, height: 56 }}>
          <BrandMark size={32} />
        </span>
        <Title order={2} size="h1" c="inherit">
          {t('login.heroTitle')}
        </Title>
        <Text size="lg" maw={480}>
          {t('login.heroText')}
        </Text>
        <Stack gap="sm" className="login-features">
          {FEATURES.map((f) => (
            <span key={f.key} className="login-feature">
              <span className="login-feature-icon" aria-hidden="true">
                <Icon name={f.icon} />
              </span>
              {t(f.key)}
            </span>
          ))}
        </Stack>
      </section>
      <section className="login-form-side">
        <Paper withBorder shadow="md" p="xl" w="100%" maw={440} radius="xl">
          <form onSubmit={submit} noValidate>
            <Stack gap="md">
              <Stack gap={2}>
                <Title order={1} size="h2">
                  {t('login.title')}
                </Title>
                <Text c="dimmed" size="sm">
                  {t('app.tagline')}
                </Text>
              </Stack>
              {error && (
                <Alert color="red" role="alert">
                  {t(error)}
                </Alert>
              )}
              <TextInput
                label={t('login.company')}
                autoComplete="organization"
                dir="ltr"
                size="lg"
                required
                error={errors.companyCode ? t('login.companyInvalid') : undefined}
                {...register('companyCode')}
              />
              <TextInput
                label={t('login.username')}
                autoComplete="username"
                dir="ltr"
                size="lg"
                required
                error={errors.username ? t('login.required') : undefined}
                {...register('username')}
              />
              <PasswordInput
                label={t('login.password')}
                autoComplete="current-password"
                size="lg"
                required
                error={errors.password ? t('login.required') : undefined}
                {...register('password')}
              />
              <Button type="submit" size="lg" fullWidth loading={isSubmitting}>
                {t('login.submit')}
              </Button>
            </Stack>
          </form>
        </Paper>
      </section>
    </main>
  );
};
