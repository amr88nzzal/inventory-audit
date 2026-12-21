import {
  ActionIcon,
  AppShell,
  Badge,
  Box,
  Burger,
  Button,
  Divider,
  Group,
  NavLink,
  SegmentedControl,
  Stack,
  Text,
  TextInput,
  Tooltip,
  useDirection,
  useComputedColorScheme,
  useMantineColorScheme,
} from '@mantine/core';
import { useDisclosure, useLocalStorage, useMediaQuery } from '@mantine/hooks';
import { Link, Outlet, useRouterState } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { applyLang, dirOf } from '../i18n';
import type { Lang } from '../i18n';
import { api } from '../api/client';
import { useAuth, useCan } from '../auth/AuthProvider';
import { BrandMark, Icon } from '../components/icons';
import { InstallAppButton } from '../components/InstallAppButton';
import { NAV_ITEMS, NAV_SECTIONS } from './nav';
import type { NavBadgeId, NavItem } from './nav';

// هيكل التطبيق: قائمة جانبية زمردية مجمّعة بأقسام سير العمل على الكمبيوتر (قابلة للطي
// لأيقونات، بعدّادات حية وبحث)، وشريط سفلي بأهم العناصر و«المزيد» على الهاتف.
// App shell: an emerald sidebar grouped by workflow on desktop (collapsible to icons,
// live counters, search) and a bottom bar with the key items plus "More" on phones.

// تطبيع بحث القائمة: همزات وتاء مربوطة وألف مقصورة، حتى يجد «اصناف» الأصناف.
// Menu-search normalization so hamza/ta-marbuta variants still match.
const normalize = (s: string): string =>
  s.toLowerCase().replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').trim();

export const AppLayout = () => {
  const { t, i18n } = useTranslation();
  const { logout, state } = useAuth();
  const can = useCan();
  const [opened, { toggle, close, open }] = useDisclosure();
  const [collapsed, setCollapsed] = useLocalStorage({
    key: 'inventory.nav-collapsed',
    defaultValue: false,
  });
  const [query, setQuery] = useState('');
  const isPhone = useMediaQuery('(max-width: 62em)');
  const { colorScheme, setColorScheme } = useMantineColorScheme();
  const computedScheme = useComputedColorScheme('light');
  const { setDirection } = useDirection();
  const path = useRouterState({ select: (s) => s.location.pathname });
  const lang = (i18n.language === 'en' ? 'en' : 'ar') as Lang;
  const items = NAV_ITEMS.filter((i) => !i.permission || can(i.permission));
  // الطي للكمبيوتر فقط؛ درج الهاتف يعرض العناوين دائمًا. Collapse is desktop-only.
  const slim = collapsed && !isPhone;
  const isActive = (to: string): boolean =>
    to === '/'
      ? path === '/'
      : to === '/items'
        ? path === '/items' || (/^\/items\/[^/]+$/.test(path) && path !== '/items/import')
        : path.startsWith(to);
  const displayName = state.status === 'authed' ? state.user.displayName : '';

  // عدّادات حقيقية بنفس استعلامات اللوحة الرئيسية ومفاتيحها، فلا طلبات مكررة.
  // Real counters reusing the dashboard's queries and keys, so no duplicate requests.
  const tasksSummary = useQuery({
    queryKey: ['tasks-summary'],
    queryFn: async () => (await api.get<{ counts: Record<string, number> }>('/tasks/summary')).data,
    enabled: can('inventory.task.read'),
    staleTime: 30_000,
  });
  const pendingSummary = useQuery({
    queryKey: ['pending-summary'],
    queryFn: async () => {
      const r = await api.get<unknown[]>('/pending-items?status=pending&page=1&pageSize=1');
      return Number((r.meta as { total?: number }).total ?? 0);
    },
    enabled: can('inventory.pending_item.read'),
    staleTime: 30_000,
  });
  const badges: Record<NavBadgeId, number | undefined> = {
    tasksInProgress: tasksSummary.data?.counts.in_progress,
    pendingItems: pendingSummary.data,
  };

  const changeLang = (next: string): void => {
    const l: Lang = next === 'en' ? 'en' : 'ar';
    void i18n.changeLanguage(l);
    applyLang(l);
    setDirection(dirOf(l));
  };

  const visible = query
    ? items.filter((i) => normalize(t(i.labelKey)).includes(normalize(query)))
    : items;
  const sections = NAV_SECTIONS.map((s) => ({
    ...s,
    items: visible.filter((i) => i.section === s.id),
  })).filter((s) => s.items.length > 0);
  const mainSections = sections.filter((s) => s.id !== 'footer');
  const footerItems = sections.find((s) => s.id === 'footer')?.items ?? [];

  // شريط الهاتف: الأهم بأولويته ثم يُكمل من الباقي لأربعة، و«المزيد» يفتح القائمة الكاملة.
  // Phone bar: priority items first, filled to four, plus "More" opening the full menu.
  const phoneItems = [
    ...items.filter((i) => i.phone).sort((a, b) => (a.phone ?? 9) - (b.phone ?? 9)),
    ...items.filter((i) => !i.phone && i.section !== 'footer'),
  ].slice(0, 4);

  const renderItem = (i: NavItem) => {
    const count = i.badge ? badges[i.badge] : undefined;
    const link = (
      <NavLink
        key={i.to}
        component={Link}
        to={i.to}
        label={slim ? undefined : t(i.labelKey)}
        aria-label={
          count
            ? `${t(i.labelKey)} — ${t(i.badge === 'pendingItems' ? 'nav.badgePending' : 'nav.badgeTasks', { count })}`
            : t(i.labelKey)
        }
        leftSection={<Icon name={i.icon} />}
        rightSection={
          count ? (
            <Badge size="sm" circle color="yellow" variant="filled" c="dark">
              {count > 99 ? '99+' : count}
            </Badge>
          ) : undefined
        }
        active={isActive(i.to)}
        onClick={close}
        className={slim ? 'nav-slim' : undefined}
      />
    );
    return slim ? (
      <Tooltip key={i.to} label={t(i.labelKey)} position={lang === 'ar' ? 'left' : 'right'}>
        {link}
      </Tooltip>
    ) : (
      link
    );
  };

  return (
    <AppShell
      header={{ height: 60 }}
      navbar={{ width: slim ? 68 : 240, breakpoint: 'lg', collapsed: { mobile: !opened } }}
      padding={{ base: 'sm', sm: 'md' }}
    >
      <a href="#main" className="skip-link">
        {t('common.skip')}
      </a>
      <AppShell.Header>
        <Group h="100%" px={{ base: 'sm', sm: 'md' }} justify="space-between" wrap="nowrap">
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
              style={{ minHeight: 40 }}
            >
              <Box component="span" visibleFrom="sm">
                {t('common.logout')}
              </Box>
            </Button>
          </Group>
        </Group>
      </AppShell.Header>
      <AppShell.Navbar p={slim ? 'xs' : 'sm'} aria-label={t('nav.main')}>
        <Stack gap={2} style={{ flex: 1, minHeight: 0 }}>
          {!slim && (
            <TextInput
              value={query}
              onChange={(e) => setQuery(e.currentTarget.value)}
              placeholder={t('nav.search')}
              aria-label={t('nav.search')}
              leftSection={<Icon name="search" size={18} />}
              className="nav-search"
              mb="xs"
            />
          )}
          <Box style={{ flex: 1, overflowY: 'auto', minHeight: 0 }}>
            {mainSections.map((s) => (
              <Box key={s.id} mb="sm">
                {slim ? (
                  <Divider my="xs" color="rgba(255,255,255,0.18)" />
                ) : (
                  <Text className="nav-section-title">{t(s.labelKey)}</Text>
                )}
                {s.items.map(renderItem)}
              </Box>
            ))}
            {visible.length === 0 && (
              <Text size="sm" c="rgba(255,255,255,0.75)" ta="center" py="md">
                {t('nav.noResults')}
              </Text>
            )}
          </Box>
          <Divider color="rgba(255,255,255,0.18)" />
          {footerItems.map(renderItem)}
          <NavLink
            component="button"
            type="button"
            label={slim ? undefined : t('common.theme.label')}
            aria-label={t('common.theme.label')}
            leftSection={<Icon name={computedScheme === 'dark' ? 'sun' : 'moon'} />}
            onClick={() => setColorScheme(computedScheme === 'dark' ? 'light' : 'dark')}
            className={slim ? 'nav-slim' : undefined}
          />
          {!slim && displayName && (
            <Group gap="xs" px="sm" py={6} wrap="nowrap">
              <span className="user-avatar" aria-hidden="true">
                {displayName.trim().charAt(0)}
              </span>
              <Text size="sm" fw={700} c="#fff" truncate>
                {displayName}
              </Text>
            </Group>
          )}
          <NavLink
            component="button"
            type="button"
            label={slim ? undefined : t('nav.collapse')}
            aria-label={t(slim ? 'nav.expand' : 'nav.collapse')}
            aria-expanded={!collapsed}
            leftSection={<Icon name={slim !== (lang === 'ar') ? 'chevronEnd' : 'chevronStart'} />}
            onClick={() => setCollapsed((v) => !v)}
            className={`nav-collapse-toggle${slim ? ' nav-slim' : ''}`}
          />
        </Stack>
      </AppShell.Navbar>
      <AppShell.Main id="main" tabIndex={-1}>
        {path === '/' && <InstallAppButton />}
        <Outlet />
      </AppShell.Main>
      {isPhone && (
        <nav className="bottom-nav" aria-label={t('nav.main')}>
          {phoneItems.map((i) => {
            const count = i.badge ? badges[i.badge] : undefined;
            return (
              <Link key={i.to} to={i.to} data-active={isActive(i.to)}>
                <span className="bottom-nav-icon">
                  <Icon name={i.icon} size={24} />
                  {count ? (
                    <span className="bottom-nav-badge">{count > 99 ? '99+' : count}</span>
                  ) : null}
                </span>
                <span>{t(i.labelKey)}</span>
              </Link>
            );
          })}
          <button type="button" onClick={open} aria-label={t('nav.more')}>
            <Icon name="more" size={24} />
            <span>{t('nav.more')}</span>
          </button>
        </nav>
      )}
    </AppShell>
  );
};
