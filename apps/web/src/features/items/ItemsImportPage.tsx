import {
  CYCLE_IMPORT_TEMPLATE,
  guessImportField,
  ITEMS_IMPORT_COLUMNS,
  ITEMS_IMPORT_TEMPLATE,
} from '@inventory/shared';
import { Alert, Anchor, Button, Group, List, Stack, Text, Title } from '@mantine/core';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import { errorKey } from '../../api/errors';
import { CsvImportFlow } from '../../components/CsvImportFlow';
import type { ImportReport } from '../../components/CsvImportFlow';
import { saveBlob } from '../../download';

const num = (r: ImportReport, k: string): number => Number(r[k] ?? 0);

// استيراد الأصناف (CSV أو Excel)؛ أرصدة الملف النظرية لا تُخزَّن هنا، وقالب الدورة يُنزَّل من هنا ليُستورد من صفحة أرصدة المهمة.
// Items import (CSV or Excel); the file's theoretical balances are not stored here, and the cycle template downloads from here to be imported on the task balances page.
export const ItemsImportPage = () => {
  const { t } = useTranslation();
  const [templateLoading, setTemplateLoading] = useState(false);
  const [templateError, setTemplateError] = useState<string | null>(null);
  // قالب Excel يبنيه الخادم؛ CSV من النص المشترك محلياً. The Excel template is built by the server; CSV comes from the shared text locally.
  const downloadXlsx = async (path: string): Promise<void> => {
    setTemplateLoading(true);
    setTemplateError(null);
    try {
      const r = await api.downloadFile(path);
      saveBlob(r.data, r.filename);
    } catch (e) {
      setTemplateError(errorKey(e, { FORBIDDEN: 'common.forbidden' }));
    } finally {
      setTemplateLoading(false);
    }
  };
  return (
    <Stack>
      <Anchor component={Link} to="/items">
        {t('items.back')}
      </Anchor>
      <Title order={1} size="h2">
        {t('import.title')}
      </Title>
      <Text c="dimmed">{t('import.intro')}</Text>
      <Stack gap="xs">
        <Text c="dimmed" size="sm">
          {t('import.cycleTemplateHint')}
        </Text>
        <Group>
          <Button
            variant="default"
            onClick={() =>
              saveBlob(
                new Blob([CYCLE_IMPORT_TEMPLATE], { type: 'text/csv' }),
                'cycle-template.csv',
              )
            }
          >
            {t('import.cycleTemplateCsv')}
          </Button>
          <Button
            variant="default"
            loading={templateLoading}
            onClick={() => void downloadXlsx('/items/import/cycle-template?format=xlsx')}
          >
            {t('import.cycleTemplateXlsx')}
          </Button>
          <Button
            variant="default"
            loading={templateLoading}
            onClick={() => void downloadXlsx('/items/import/template?format=xlsx')}
          >
            {t('import.itemsTemplateXlsx')}
          </Button>
        </Group>
        {templateError && <Alert color="red">{t(templateError)}</Alert>}
      </Stack>
      <CsvImportFlow
        hideAbsentOption
        endpoint="/items/import"
        advanced={{
          targets: ITEMS_IMPORT_COLUMNS.map((c) => ({
            ...c,
            labelKey: `import.adv.field.${c.field}`,
          })),
          guess: guessImportField,
        }}
        template={{ text: ITEMS_IMPORT_TEMPLATE, filename: 'items-template.csv' }}
        stats={(r) => [
          ['import.stat.totalRows', r.totalRows],
          ['import.stat.created', num(r, 'created')],
          ['import.stat.updated', num(r, 'updated')],
          ['import.stat.aliasesAdded', num(r, 'aliasesAdded')],
          ['import.stat.unchanged', num(r, 'unchanged')],
          ['import.stat.hidden', num(r, 'hidden')],
          ['import.stat.restored', num(r, 'restored')],
          ['import.stat.theoreticalBalances', num(r, 'theoreticalBalances')],
          ['import.stat.skipped', r.skipped],
          ['import.stat.errorsTotal', r.errorsTotal],
        ]}
        writeCount={(r) =>
          num(r, 'created') + num(r, 'updated') + num(r, 'hidden') + num(r, 'restored')
        }
        confirmMessage={(r, tr) =>
          tr('import.confirmMessage', {
            created: num(r, 'created'),
            updated: num(r, 'updated'),
            skipped: r.skipped,
          })
        }
        onApplied={(qc) => qc.invalidateQueries({ queryKey: ['items'] })}
        afterResult={(r) => (
          <Stack gap="xs">
            {num(r, 'theoreticalBalances') > 0 && (
              <Alert color="orange">
                {t('import.balancesNotStored', { count: num(r, 'theoreticalBalances') })}
              </Alert>
            )}
            <List>
              <List.Item>
                <Anchor component={Link} to="/items">
                  {t('import.viewItems')}
                </Anchor>
              </List.Item>
            </List>
          </Stack>
        )}
      />
    </Stack>
  );
};
