import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  ITEMS_IMPORT_TEMPLATE,
  ITEMS_IMPORT_TEMPLATE_HEADERS,
  ITEMS_IMPORT_TEMPLATE_ROWS,
} from '@inventory/shared';
import { writeXlsx } from './xlsx';

// نموذج استيراد الأصناف بصيغتيه: CSV عربي الأعمدة وExcel بنفس الأعمدة والأمثلة.
// The items import template in both forms: Arabic-column CSV and Excel with the same columns/examples.
export const itemsTemplateXlsx = (): Buffer =>
  writeXlsx([
    {
      name: 'الأصناف',
      rows: [[...ITEMS_IMPORT_TEMPLATE_HEADERS], ...ITEMS_IMPORT_TEMPLATE_ROWS.map((r) => [...r])],
      rtl: true,
      freezeRows: 1,
      boldRows: [0],
      widths: [18, 32, 12, 10, 14, 16, 16, 14, 14, 30, 16, 14, 18, 16, 14, 18],
    },
  ]);

export const writeItemsTemplateFiles = async (
  dir: string,
): Promise<{ csv: string; xlsx: string }> => {
  await mkdir(dir, { recursive: true });
  const csv = path.join(dir, 'items-import-template.csv');
  const xlsx = path.join(dir, 'items-import-template.xlsx');
  await writeFile(csv, ITEMS_IMPORT_TEMPLATE, 'utf8');
  await writeFile(xlsx, itemsTemplateXlsx());
  return { csv, xlsx };
};
