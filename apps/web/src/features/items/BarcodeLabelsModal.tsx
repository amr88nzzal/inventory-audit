import { encodeCode128 } from '@inventory/shared';
import {
  Alert,
  Button,
  Checkbox,
  Group,
  Modal,
  NumberInput,
  Select,
  Stack,
  Text,
} from '@mantine/core';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Item } from './types';

export type LabelSize = '50x30' | '70x40' | 'a4';

export interface LabelOptions {
  // تضمين ملصق لكل وحدة تعبئة لها باركود. Include a label for every pack unit that has a barcode.
  includePackUnits: boolean;
  // نسخ كل ملصق (1–20). Copies of each label (1–20).
  copies: number;
  showPrice: boolean;
}

export interface BarcodeLabel {
  key: string;
  itemId: string;
  name: string;
  sku: string | null;
  price: string | null;
  barcode: string;
  // وحدة التعبئة ومعاملها؛ null لملصق الوحدة الأساسية. The pack unit and its factor; null for the base-unit label.
  unitName: string | null;
  factor: string | null;
  // عروض شرائط/فراغات Code 128؛ null إن تعذّر الترميز (غير ASCII) فيظهر الباركود نصاً.
  // Code 128 bar/space widths; null when unencodable (non-ASCII), so the barcode shows as text.
  widths: number[] | null;
}

// معامل بلا أصفار زائدة: "24.000" تصير "24". A factor without trailing zeros: "24.000" becomes "24".
const trimFactor = (factor: string): string =>
  factor.includes('.') ? factor.replace(/0+$/, '').replace(/\.$/, '') : factor;

const widthsOf = (barcode: string): number[] | null => {
  try {
    return encodeCode128(barcode);
  } catch {
    return null;
  }
};

// قائمة الملصقات النقية: الأساسي ثم وحدات التعبئة ذات الباركود، مكررة بعدد النسخ.
// The pure label list: the base label then pack units with barcodes, repeated per copy count.
export const buildLabels = (items: readonly Item[], opts: LabelOptions): BarcodeLabel[] => {
  const copies = Math.min(20, Math.max(1, Math.trunc(opts.copies) || 1));
  const labels: BarcodeLabel[] = [];
  for (const item of items) {
    const own: Omit<BarcodeLabel, 'key'>[] = [
      {
        itemId: item.id,
        name: item.name,
        sku: item.sku,
        price: opts.showPrice ? item.price : null,
        barcode: item.barcode,
        unitName: null,
        factor: null,
        widths: widthsOf(item.barcode),
      },
    ];
    if (opts.includePackUnits)
      for (const unit of item.units ?? [])
        if (unit.barcode)
          own.push({
            itemId: item.id,
            name: item.name,
            sku: item.sku,
            price: opts.showPrice ? item.price : null,
            barcode: unit.barcode,
            unitName: unit.name,
            factor: trimFactor(unit.factor),
            widths: widthsOf(unit.barcode),
          });
    for (let copy = 0; copy < copies; copy++)
      for (const label of own)
        labels.push({ ...label, key: `${label.itemId}-${label.barcode}-${copy}` });
  }
  return labels;
};

const escapeHtml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// SVG الشرائط مع منطقة هادئة 10 وحدات في كل جهة. The bars SVG with a 10-module quiet zone on each side.
const barsSvg = (widths: number[]): string => {
  const quiet = 10;
  const total = widths.reduce((sum, w) => sum + w, 0) + quiet * 2;
  let x = quiet;
  const rects: string[] = [];
  widths.forEach((w, i) => {
    if (i % 2 === 0) rects.push(`<rect x="${x}" y="0" width="${w}" height="50" fill="#000"/>`);
    x += w;
  });
  return `<svg viewBox="0 0 ${total} 50" preserveAspectRatio="none" aria-hidden="true">${rects.join('')}</svg>`;
};

// مستند الطباعة: مقاسات بالمليمتر و@page لكل مقاس؛ شبكة A4 ثلاثية الأعمدة.
// The print document: millimetre sizes and an @page per size; the A4 grid has three columns.
export const buildLabelsHtml = (
  labels: readonly BarcodeLabel[],
  size: LabelSize,
  texts: { dir: 'rtl' | 'ltr'; unencodable: string },
): string => {
  const page =
    size === 'a4'
      ? '@page { size: A4; margin: 10mm; }'
      : `@page { size: ${size === '50x30' ? '50mm 30mm' : '70mm 40mm'}; margin: 0; }`;
  const labelCss =
    size === 'a4'
      ? '.label { height: 35mm; border: 0.2mm dashed #999; } .sheet { display: grid; grid-template-columns: repeat(3, 1fr); gap: 2mm; }'
      : `.label { width: ${size === '50x30' ? '50mm' : '70mm'}; height: ${size === '50x30' ? '30mm' : '40mm'}; break-after: page; page-break-after: always; } .label:last-child { break-after: auto; page-break-after: auto; }`;
  const font = size === '50x30' ? '3.2mm' : '4mm';
  const body = labels
    .map((label) => {
      const unit = label.unitName
        ? `<div class="unit">${escapeHtml(label.unitName)} ×${escapeHtml(label.factor ?? '')}</div>`
        : '';
      const sku = label.sku ? `<div class="sku">${escapeHtml(label.sku)}</div>` : '';
      const price = label.price ? `<div class="price">${escapeHtml(label.price)}</div>` : '';
      const bars = label.widths
        ? `${barsSvg(label.widths)}<div class="code" dir="ltr">${escapeHtml(label.barcode)}</div>`
        : `<div class="code big" dir="ltr">${escapeHtml(label.barcode)}</div><div class="warn">${escapeHtml(texts.unencodable)}</div>`;
      return `<div class="label"><div class="name">${escapeHtml(label.name)}</div>${unit}${sku}${bars}${price}</div>`;
    })
    .join('');
  return `<!DOCTYPE html><html dir="${texts.dir}"><head><meta charset="utf-8"><title>labels</title><style>
${page}
* { box-sizing: border-box; margin: 0; padding: 0; }
body { font-family: sans-serif; color: #000; }
.label { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 0.6mm; padding: 1.5mm; text-align: center; overflow: hidden; font-size: ${font}; }
.name { font-weight: 700; line-height: 1.15; max-height: 2.3em; overflow: hidden; }
.unit { font-weight: 700; }
.sku, .price { font-size: 0.85em; }
svg { width: 100%; height: ${size === '50x30' ? '10mm' : '14mm'}; }
.code { font-family: monospace; letter-spacing: 0.4mm; font-size: 0.9em; }
.code.big { font-size: 1.2em; font-weight: 700; }
.warn { font-size: 0.8em; }
${labelCss}
</style></head><body><div class="sheet">${body}</div></body></html>`;
};

// طباعة ملصقات الأصناف المعروضة/المحددة في نافذة طباعة جديدة بمقاسات الملصقات الحقيقية.
// Print labels for the shown/selected items in a new print window at real label sizes.
export const BarcodeLabelsModal = ({
  opened,
  items,
  selected,
  onClose,
}: {
  opened: boolean;
  items: Item[];
  // المحدد إن وجد وإلا صفحة العرض الحالية (لتوضيح النطاق). The selection when there is one, else the current page (to state the scope).
  selected: boolean;
  onClose: () => void;
}) => {
  const { t, i18n } = useTranslation();
  const [includePackUnits, setIncludePackUnits] = useState(true);
  const [copies, setCopies] = useState<number | string>(1);
  const [size, setSize] = useState<LabelSize>('50x30');
  const [showPrice, setShowPrice] = useState(false);
  const [blocked, setBlocked] = useState(false);

  const labels = useMemo(
    () =>
      buildLabels(items, {
        includePackUnits,
        copies: typeof copies === 'number' ? copies : Number(copies) || 1,
        showPrice,
      }),
    [items, includePackUnits, copies, showPrice],
  );
  const unencodable = [...new Set(labels.filter((l) => !l.widths).map((l) => l.barcode))];
  // مغلقة = غير موجودة في الصفحة أصلاً (لا عناصر مخفية). Closed means absent from the page entirely (no hidden controls).
  if (!opened) return null;

  const print = (): void => {
    setBlocked(false);
    const win = window.open('', '_blank');
    if (!win) {
      setBlocked(true);
      return;
    }
    win.document.open();
    win.document.write(
      buildLabelsHtml(labels, size, {
        dir: i18n.language === 'en' ? 'ltr' : 'rtl',
        unencodable: t('labels.unencodableShort'),
      }),
    );
    win.document.close();
    win.focus();
    win.print();
  };

  return (
    <Modal
      closeButtonProps={{ 'aria-label': t('common.closeDialog') }}
      opened={opened}
      onClose={onClose}
      title={t('labels.title')}
      centered
    >
      <Stack>
        <Text c="dimmed">
          {t(selected ? 'labels.scopeSelected' : 'labels.scopePage', { count: items.length })}
        </Text>
        <Checkbox
          label={t('labels.includePack')}
          checked={includePackUnits}
          onChange={(e) => setIncludePackUnits(e.currentTarget.checked)}
        />
        <Group grow align="flex-start">
          <NumberInput
            label={t('labels.copies')}
            min={1}
            max={20}
            clampBehavior="strict"
            allowDecimal={false}
            value={copies}
            onChange={setCopies}
          />
          <Select
            label={t('labels.size')}
            allowDeselect={false}
            data={[
              { value: '50x30', label: t('labels.size50') },
              { value: '70x40', label: t('labels.size70') },
              { value: 'a4', label: t('labels.sizeA4') },
            ]}
            value={size}
            onChange={(v) => v && setSize(v as LabelSize)}
          />
        </Group>
        <Checkbox
          label={t('labels.showPrice')}
          checked={showPrice}
          onChange={(e) => setShowPrice(e.currentTarget.checked)}
        />
        <Text fw={600}>{t('labels.count', { count: labels.length })}</Text>
        {items.length === 0 && <Alert color="orange">{t('labels.empty')}</Alert>}
        {unencodable.length > 0 && (
          <Alert color="orange">
            {t('labels.unencodable', { barcodes: unencodable.join('، ') })}
          </Alert>
        )}
        {blocked && <Alert color="red">{t('labels.popupBlocked')}</Alert>}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button disabled={labels.length === 0} onClick={print}>
            {t('labels.print')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
};
