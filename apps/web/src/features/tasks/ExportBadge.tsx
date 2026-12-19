import { Badge } from '@mantine/core';
import { useTranslation } from 'react-i18next';
import type { ExportState } from './types';

// شارة تصدير المهمة: لم تُصدَّر / آخر تصدير / تغيّرت منذ التصدير، فلا يُرسل ملف قديم للمحاسبة.
// Task export badge: never exported / last export / changed since export, so no stale file reaches accounting.
export const ExportBadge = ({ state }: { state: ExportState | null | undefined }) => {
  const { t, i18n } = useTranslation();
  if (!state) return null;
  if (state.status === 'never')
    return (
      <Badge variant="light" color="gray">
        {t('exportBadge.never')}
      </Badge>
    );
  const when = state.lastExportedAt
    ? new Intl.DateTimeFormat(i18n.language, { dateStyle: 'short', timeStyle: 'short' }).format(
        new Date(state.lastExportedAt),
      )
    : '';
  return state.status === 'changed' ? (
    <Badge variant="filled" color="orange" title={t('exportBadge.changedHint', { when })}>
      {t('exportBadge.changed')}
    </Badge>
  ) : (
    <Badge variant="light" color="teal" title={state.lastExportKind ?? undefined}>
      {t('exportBadge.exported', { when })}
    </Badge>
  );
};
