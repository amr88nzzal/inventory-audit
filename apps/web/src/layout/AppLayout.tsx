import {
  ActionIcon,
  AppShell,
  Box,
  Burger,
  Button,
  Group,
  NavLink,
  SegmentedControl,
  Stack,
  Text,
  useDirection,
  useComputedColorScheme,
  useMantineColorScheme,
} from '@mantine/core';
import { useDisclosure, useMediaQuery } from '@mantine/hooks';
import { Link, Outlet, useRouterState } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { applyLang, dirOf } from '../i18n';
import type { Lang } from '../i18n';
import { useAuth, useCan } from '../auth/AuthProvider';
import { BrandMark, Icon } from '../components/icons';
import { InstallAppButton } from '../components/InstallAppButton';
import { NAV_ITEMS } from './nav';

// هيكل التطبيق: شريط جانبي زمردي بأيقونات على الكمبيوتر، وشريط تنقّل سفلي عائم على الهاتف.
// App shell: an emerald icon sidebar on desktop and a floating bottom navigation bar on phones.
export const AppLayout = () => {
  const { t, i18n } = useTranslation();
  const { logout, state } = useAuth();
  const can = useCan();
  const [opened, { toggle, close }] = useDisclosure();
  const isPhone = useMediaQuery('(max-width: 62em)');
  const { colorScheme, setColorScheme } = useMantineColorScheme();
  const computedScheme = useComputedColorScheme('light');
  const { setDirection } = useDirection();
  const path = useRouterState({ select: (s) => s.location.pathname });
  const lang = (i18n.language === 'en' ? 'en' : 'ar') as Lang;
  const items = NAV_ITEMS.filter((i) => !i.permission || can(i.permission));
  const isActive = (to: string): boolean => (to === '/' ? path === '/' : path.startsWith(to));
  const displayName = state.status === 'authed' ? state.user.displayName : '';

  const changeLang = (next: string): void => {
    const l: Lang = next === 'en' ? 'en' : 'ar';
    void i18n.changeLanguage(l);
    applyLang(l);
    setDirection(dirOf(l));
  };

  return (
    <AppShell
      header={{ height: 68 }}
      navbar={{ width: 264, breakpoint: 'lg', collapsed: { mobile: !opened } }}
      padding={{ base: 'sm', sm: 'lg' }}
    >
      <a href="#main" className="skip-link">
        {t('common.skip')}
      </a>
      <AppShell.Header>
        <Group h="100%" px={{ base: 'sm', sm: 'lg' }} justify="space-between" wrap="nowrap">
          <Group wrap="nowrap" gap="sm">
            <Burger
              opened={opened}
              onClick={toggle}
              hiddenFrom="lg"
              size="md"
              aria-label={t('nav.main')}
            />
            <span className="brand-mark" aria-hidden="true">
              <BrandMark />
            </span>
            <Stack gap={0}>
              <Text fw={800} size="lg" lh={1.1}>
                {t('app.name')}
              </Text>
              <Text size="sm" c="dimmed" visibleFrom="lg">
                {t('app.tagline')}
              </Text>
            </Stack>
          </Group>
          <Group wrap="nowrap" gap="xs">
            <Box visibleFrom="sm">
              <SegmentedControl
                size="sm"
                aria-label={t('common.language')}
                value={lang}
                onChange={changeLang}
                data={[
                  { value: 'ar', label: t('common.arabic') },
                  { value: 'en', label: t('common.english') },
                ]}
              />
            </Box>
            <Box visibleFrom="lg">
              <SegmentedControl
                size="sm"
                aria-label={t('common.theme.label')}
                value={colorScheme}
                onChange={(v) =>
                  setColorScheme(v === 'dark' ? 'dark' : v === 'light' ? 'light' : 'auto')
                }
                data={[
                  { value: 'light', label: t('common.theme.light') },
                  { value: 'dark', label: t('common.theme.dark') },
                  { value: 'auto', label: t('common.theme.auto') },
                ]}
              />
            </Box>
            <Box hiddenFrom="lg">
              <ActionIcon
                variant="light"
                color="brand"
                size={44}
                radius="md"
                aria-label={t('common.theme.label')}
                onClick={() => setColorScheme(computedScheme === 'dark' ? 'light' : 'dark')}
              >
                <Icon name={computedScheme === 'dark' ? 'sun' : 'moon'} size={24} />
              </ActionIcon>
            </Box>
            {displayName && (
              <span className="user-chip">
                <span className="user-avatar" aria-hidden="true">
                  {displayName.trim().charAt(0)}
                </span>
                <Box component="span" visibleFrom="md">
                  {displayName}
                </Box>
              </span>
            )}
            <Button
              variant="light"
              color="red"
              size="sm"
              leftSection={<Icon name="logout" size={18} />}
              aria-label={t('common.logout')}
              onClick={() => void logout()}
              style={{ minHeight: 44 }}
            >
              <Box component="span" visibleFrom="sm">
                {t('common.logout')}
              </Box>
            </Button>
          </Group>
        </Group>
      </AppShell.Header>
      <AppShell.Navbar p="md" aria-label={t('nav.main')}>
        <Stack gap={4}>
          {items.map((i) => (
            <NavLink
              key={i.to}
              component={Link}
              to={i.to}
              label={t(i.labelKey)}
              leftSection={<Icon name={i.icon} />}
              active={isActive(i.to)}
              onClick={close}
            />
          ))}
        </Stack>
      </AppShell.Navbar>
      <AppShell.Main id="main" tabIndex={-1}>
        {path === '/' && <InstallAppButton />}
        <Outlet />
      </AppShell.Main>
      {isPhone && (
        <nav className="bottom-nav" aria-label={t('nav.main')}>
          {items.slice(0, 5).map((i) => (
            <Link key={i.to} to={i.to} data-active={isActive(i.to)}>
              <Icon name={i.icon} size={24} />
              <span>{t(i.labelKey)}</span>
            </Link>
          ))}
        </nav>
      )}
    </AppShell>
  );
};
