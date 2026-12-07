import {
  buildMappedCsv,
  CSV_ENCODINGS,
  CsvError,
  decodeCsvBytes,
  guessMapping,
  IMPORT_MAX_BYTES,
  missingRequired,
  readCsvTable,
} from '@inventory/shared';
import type { CsvDelimiter, CsvEncoding, MappingTarget } from '@inventory/shared';
import {
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  FileInput,
  Group,
  Select,
  Stack,
  Table,
  Text,
  Title,
} from '@mantine/core';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, ApiError } from '../api/client';
import { errorKey } from '../api/errors';
import { ConfirmDialog } from './ConfirmDialog';

interface RowError {
  line: number;
  field: string | null;
  code: string;
  message: string;
}
// تقرير مشترك؛ ما يخص كل استيراد (جديد/محدَّث…) يصل في حقول إضافية.
// A common report; each import's own counters (created/updated…) arrive as extra fields.
export interface ImportReport {
  mode: 'preview' | 'apply';
  totalRows: number;
  validRows: number;
  skipped: number;
  errorsTotal: number;
  errors: RowError[];
  errorsTruncated: boolean;
  ignoredColumns: string[];
  [extra: string]: unknown;
}

const IMPORT_ERRORS = {
  IMPORT_EMPTY_FILE: 'import.emptyFile',
  IMPORT_EMPTY: 'import.nothingValid',
  IMPORT_MISSING_COLUMNS: 'import.missingColumns',
  IMPORT_TOO_MANY_ROWS: 'import.tooManyRows',
  IMPORT_BAD_CSV: 'import.badCsv',
  IMPORT_DUPLICATE_COLUMNS: 'import.duplicateColumns',
  IMPORT_INVALID: 'import.invalidRows',
  IMPORT_CONFLICT: 'import.conflict',
  TASK_NOT_EDITABLE: 'tasks.notEditable',
  UNSUPPORTED_MEDIA_TYPE: 'import.badCsv',
  FORBIDDEN: 'common.forbidden',
};
const ROW_CODES = [
  'REQUIRED',
  'INVALID_VALUE',
  'DUPLICATE_IN_FILE',
  'SKU_TAKEN',
  'BASE_UNIT_CONFLICT',
  'ITEM_NOT_FOUND',
];

// ينزّل القالب من نص مشترك (لا طلب للخادم). Downloads the template from shared text (no server call).
const downloadTemplate = (text: string, filename: string): void => {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
};

// معاينة أولاً ثم تطبيق بتأكيد يعرض الأثر؛ الملف يُقرأ في المتصفح ويُرسل نصاً. مشترك بين استيراد الأصناف ولقطة الرصيد.
// Preview first, then apply behind a confirmation showing the impact; the file is read in the browser and sent as text. Shared by the items import and the balance snapshot.
// قراءة بايتات الملف (FileReader احتياطاً لبيئات بلا arrayBuffer). Read a file's bytes (FileReader as a fallback where arrayBuffer is missing).
const readBytes = (f: File): Promise<ArrayBuffer> =>
  typeof f.arrayBuffer === 'function'
    ? f.arrayBuffer()
    : new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(r.result as ArrayBuffer);
        r.onerror = () => reject(r.error);
        r.readAsArrayBuffer(f);
      });

export interface AdvancedImport {
  // الحقول المتاحة للتعيين؛ `labelKey` مفتاح ترجمة اسمها. The fields available for mapping; `labelKey` is the translation key of its name.
  targets: (MappingTarget & { labelKey: string })[];
  guess: (header: string) => string | null;
}

export const CsvImportFlow = ({
  endpoint,
  template,
  stats,
  writeCount,
  confirmMessage,
  onApplied,
  afterResult,
  advanced,
}: {
  endpoint: string;
  template: { text: string; filename: string };
  stats: (r: ImportReport) => [labelKey: string, value: number][];
  // كم صفاً سيُكتب فعلاً (يعطّل التطبيق إن صفر). How many rows will really be written (disables apply at zero).
  writeCount: (r: ImportReport) => number;
  confirmMessage: (r: ImportReport, t: TFunction) => string;
  onApplied?: (qc: QueryClient) => Promise<void>;
  afterResult?: React.ReactNode;
  // يفعّل «خيارات متقدمة»: الترميز والفاصل وصف الرأس وتعيين الأعمدة. Enables the «advanced options»: encoding, delimiter, header row and column mapping.
  advanced?: AdvancedImport;
}) => {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [report, setReport] = useState<ImportReport | null>(null);
  const [skipInvalid, setSkipInvalid] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [adv, setAdv] = useState(false);
  const [bytes, setBytes] = useState<ArrayBuffer | null>(null);
  const [encoding, setEncoding] = useState<CsvEncoding>('utf-8');
  const [delimiter, setDelimiter] = useState<'auto' | CsvDelimiter>('auto');
  const [hasHeader, setHasHeader] = useState(true);
  const [mapping, setMapping] = useState<Record<string, number | undefined>>({});

  // الجدول المقروء بالخيارات الحالية؛ خطأ القراءة يظهر بدل الانهيار. The table read with the current options; a read error is shown instead of crashing.
  const table = useMemo(() => {
    if (!advanced || !adv || !bytes) return null;
    try {
      return readCsvTable(decodeCsvBytes(bytes, encoding), {
        hasHeader,
        ...(delimiter === 'auto' ? {} : { delimiter }),
      });
    } catch (e) {
      if (e instanceof CsvError) return 'bad' as const;
      throw e;
    }
  }, [advanced, adv, bytes, encoding, delimiter, hasHeader]);
  const mappedText =
    advanced && table && table !== 'bad' ? buildMappedCsv(table, advanced.targets, mapping) : null;
  const sendText = adv && advanced ? mappedText : text;
  // تغيير أي خيار قراءة يعيد التعيين التلقائي ويبطل المعاينة. Changing any read option redoes the auto mapping and voids the preview.
  const reread = (next: {
    encoding?: CsvEncoding;
    delimiter?: 'auto' | CsvDelimiter;
    hasHeader?: boolean;
    bytes?: ArrayBuffer | null;
  }) => {
    const b = next.bytes === undefined ? bytes : next.bytes;
    const enc = next.encoding ?? encoding;
    const del = next.delimiter ?? delimiter;
    const hh = next.hasHeader ?? hasHeader;
    if (next.encoding) setEncoding(enc);
    if (next.delimiter) setDelimiter(del);
    if (next.hasHeader !== undefined) setHasHeader(hh);
    if (next.bytes !== undefined) setBytes(b);
    setReport(null);
    run.reset();
    if (!advanced || !b) return setMapping({});
    try {
      const t = readCsvTable(decodeCsvBytes(b, enc), {
        hasHeader: hh,
        ...(del === 'auto' ? {} : { delimiter: del }),
      });
      setMapping(guessMapping(t.columns, advanced.guess));
    } catch {
      setMapping({});
    }
  };

  const run = useMutation({
    mutationFn: async (mode: 'preview' | 'apply') => {
      const q = new URLSearchParams({ mode, skipInvalid: String(skipInvalid) });
      return (await api.postText<ImportReport>(`${endpoint}?${q.toString()}`, sendText ?? '')).data;
    },
    onSuccess: async (r) => {
      setReport(r);
      setConfirming(false);
      if (r.mode === 'apply') await onApplied?.(qc);
    },
    onError: (e) => {
      setConfirming(false);
      // رفض التطبيق بسبب أخطاء يحمل التقرير نفسه. An apply refused for invalid rows carries the report itself.
      if (e instanceof ApiError && e.code === 'IMPORT_INVALID' && e.details)
        setReport(e.details as ImportReport);
    },
  });

  const pick = async (f: File | null) => {
    setFile(f);
    setReport(null);
    setText(null);
    setBytes(null);
    setMapping({});
    setFileError(null);
    run.reset();
    if (!f) return;
    if (!/\.(csv|txt)$/i.test(f.name)) return setFileError('import.badExtension');
    if (f.size > IMPORT_MAX_BYTES) return setFileError('import.tooBig');
    setText(await f.text());
    if (advanced && adv) reread({ bytes: await readBytes(f) });
  };
  const toggleAdvanced = async (on: boolean) => {
    setAdv(on);
    setReport(null);
    run.reset();
    if (on && file && !fileError && !bytes) reread({ bytes: await readBytes(file) });
  };

  const applied = report?.mode === 'apply';
  const hasErrors = (report?.errorsTotal ?? 0) > 0;
  const canApply =
    report?.mode === 'preview' && writeCount(report) > 0 && (!hasErrors || skipInvalid);

  return (
    <Stack>
      <Group>
        <Button
          variant="default"
          onClick={() => downloadTemplate(template.text, template.filename)}
        >
          {t('import.template')}
        </Button>
      </Group>

      <Card withBorder>
        <Stack>
          <FileInput
            label={t('import.file')}
            description={t('import.fileHint')}
            accept=".csv,.txt,text/csv,text/plain"
            value={file}
            onChange={(f) => void pick(f)}
            clearable
            error={fileError ? t(fileError) : undefined}
          />
          {advanced && (
            <Checkbox
              label={t('import.adv.toggle')}
              description={t('import.adv.toggleHint')}
              checked={adv}
              onChange={(e) => void toggleAdvanced(e.currentTarget.checked)}
            />
          )}
          {advanced && adv && bytes && (
            <Stack gap="xs">
              <Group grow align="flex-start">
                <Select
                  label={t('import.adv.encoding')}
                  allowDeselect={false}
                  data={CSV_ENCODINGS.map((v) => ({ value: v, label: t(`import.adv.enc.${v}`) }))}
                  value={encoding}
                  onChange={(v) => v && reread({ encoding: v as CsvEncoding })}
                />
                <Select
                  label={t('import.adv.delimiter')}
                  allowDeselect={false}
                  data={[
                    { value: 'auto', label: t('import.adv.del.auto') },
                    { value: ',', label: t('import.adv.del.comma') },
                    { value: ';', label: t('import.adv.del.semicolon') },
                    { value: '\t', label: t('import.adv.del.tab') },
                  ]}
                  value={delimiter}
                  onChange={(v) => v && reread({ delimiter: v as 'auto' | CsvDelimiter })}
                />
              </Group>
              <Checkbox
                label={t('import.adv.hasHeader')}
                checked={hasHeader}
                onChange={(e) => reread({ hasHeader: e.currentTarget.checked })}
              />
              {table === 'bad' && <Alert color="red">{t('import.badCsv')}</Alert>}
              {table && table !== 'bad' && (
                <>
                  <Text fw={600}>{t('import.adv.mapping')}</Text>
                  {advanced.targets.map((tg) => (
                    <Select
                      key={tg.field}
                      label={t(tg.labelKey)}
                      withAsterisk={tg.required}
                      placeholder={t('import.adv.notMapped')}
                      clearable={!tg.required}
                      data={table.columns.map((c, i) => ({ value: String(i), label: c }))}
                      value={mapping[tg.field] === undefined ? null : String(mapping[tg.field])}
                      onChange={(v) => {
                        setMapping({ ...mapping, [tg.field]: v === null ? undefined : Number(v) });
                        setReport(null);
                        run.reset();
                      }}
                    />
                  ))}
                  {missingRequired(advanced.targets, mapping).length > 0 && (
                    <Alert color="orange">
                      {t('import.adv.missing', {
                        fields: advanced.targets
                          .filter((tg) =>
                            missingRequired(advanced.targets, mapping).includes(tg.field),
                          )
                          .map((tg) => t(tg.labelKey))
                          .join('، '),
                      })}
                    </Alert>
                  )}
                  <Text c="dimmed" size="sm">
                    {t('import.adv.rows', { count: table.rows.length })}
                  </Text>
                </>
              )}
            </Stack>
          )}
          <Checkbox
            label={t('import.skipInvalid')}
            description={t('import.skipInvalidHint')}
            checked={skipInvalid}
            onChange={(e) => {
              // تغيير الخيار يبطل المعاينة: الأرقام المعروضة لم تعد تخصه. Changing it voids the preview: the shown counts no longer match.
              setSkipInvalid(e.currentTarget.checked);
              setReport(null);
              run.reset();
            }}
          />
          <Group>
            <Button
              onClick={() => run.mutate('preview')}
              disabled={sendText === null}
              loading={run.isPending && run.variables === 'preview'}
            >
              {t('import.preview')}
            </Button>
            <Button
              color="teal"
              onClick={() => setConfirming(true)}
              disabled={!canApply}
              loading={run.isPending && run.variables === 'apply'}
            >
              {t('import.apply')}
            </Button>
          </Group>
        </Stack>
      </Card>

      {run.isError && <Alert color="red">{t(errorKey(run.error, IMPORT_ERRORS))}</Alert>}

      {report && (
        <Card withBorder>
          <Stack>
            <Group justify="space-between">
              <Title order={2} size="h4">
                {t(applied ? 'import.resultApplied' : 'import.resultPreview')}
              </Title>
              <Badge color={applied ? 'teal' : 'gray'} variant="light">
                {t(applied ? 'import.badgeApplied' : 'import.badgePreview')}
              </Badge>
            </Group>
            <Table>
              <Table.Tbody>
                {stats(report).map(([k, v]) => (
                  <Table.Tr key={k}>
                    <Table.Th scope="row">{t(k)}</Table.Th>
                    <Table.Td>{v}</Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
            {report.ignoredColumns.length > 0 && (
              <Alert color="orange">
                {t('import.ignoredColumns', { cols: report.ignoredColumns.join('، ') })}
              </Alert>
            )}
            {report.errors.length > 0 && (
              <Stack gap="xs">
                <Text fw={600}>{t('import.errors')}</Text>
                <Table.ScrollContainer minWidth={360}>
                  <Table striped>
                    <Table.Thead>
                      <Table.Tr>
                        <Table.Th>{t('import.line')}</Table.Th>
                        <Table.Th>{t('import.field')}</Table.Th>
                        <Table.Th>{t('import.problem')}</Table.Th>
                      </Table.Tr>
                    </Table.Thead>
                    <Table.Tbody>
                      {report.errors.map((e, i) => (
                        <Table.Tr key={`${e.line}-${e.field}-${i}`}>
                          <Table.Td>{e.line}</Table.Td>
                          <Table.Td>{e.field ?? '—'}</Table.Td>
                          <Table.Td>
                            {ROW_CODES.includes(e.code) ? t(`import.row.${e.code}`) : e.code}
                          </Table.Td>
                        </Table.Tr>
                      ))}
                    </Table.Tbody>
                  </Table>
                </Table.ScrollContainer>
                {report.errorsTruncated && (
                  <Text c="dimmed" size="sm">
                    {t('import.truncated', {
                      shown: report.errors.length,
                      total: report.errorsTotal,
                    })}
                  </Text>
                )}
              </Stack>
            )}
            {!applied && hasErrors && !skipInvalid && (
              <Alert color="orange">{t('import.fixOrSkip')}</Alert>
            )}
            {applied && afterResult}
          </Stack>
        </Card>
      )}

      <ConfirmDialog
        opened={confirming}
        title={t('import.confirmTitle')}
        message={report ? confirmMessage(report, t) : ''}
        confirmLabel={t('import.apply')}
        loading={run.isPending}
        error={run.isError ? t(errorKey(run.error, IMPORT_ERRORS)) : null}
        onConfirm={() => run.mutate('apply')}
        onClose={() => setConfirming(false)}
      />
    </Stack>
  );
};
