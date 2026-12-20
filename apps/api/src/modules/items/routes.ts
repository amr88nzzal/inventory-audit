import {
  BARCODE_PATTERN,
  IMPORT_MAX_BYTES,
  ImportFileError,
  CYCLE_IMPORT_HEADERS,
  CYCLE_IMPORT_TEMPLATE,
  ITEMS_IMPORT_TEMPLATE,
  parseItemsRows,
  addItemBarcodeSchema,
  applyUnitTemplateSchema,
  createUnitTemplateSchema,
  updateUnitTemplateSchema,
  bulkDeleteItemsSchema,
  createItemSchema,
  itemListQuerySchema,
  updateItemSchema,
} from '@inventory/shared';
import { Router, raw } from 'express';
import type { Request } from 'express';
import { z } from 'zod';
import { AppError } from '../../errors';
import { parseInput } from '../../validation';
import type { RequirePermission } from '../rbac';
import { tableFromUpload } from '../import-file';
import { writeXlsx } from '../../xlsx';
import { itemsTemplateXlsx } from '../../items-template';
import { importItems } from './import';
import {
  addItemBarcode,
  applyUnitTemplate,
  createUnitTemplate,
  deleteUnitTemplate,
  listUnitTemplates,
  updateUnitTemplate,
  bulkDeleteItems,
  createItem,
  deleteItem,
  exportItemsCsv,
  getItem,
  getItemByBarcode,
  listItems,
  removeItemBarcode,
  updateItem,
} from './service';
import type { Actor, ItemDeps } from './service';

const uuidSchema = z.uuid();
const importQuerySchema = z
  .object({
    mode: z.enum(['preview', 'apply']).default('preview'),
    skipInvalid: z.enum(['true', 'false']).default('false'),
    hideAbsent: z.enum(['true', 'false']).default('false'),
  })
  .strict();
const idParam = (req: Request): string => {
  const parsed = uuidSchema.safeParse(req.params['id']);
  if (!parsed.success) throw new AppError('NOT_FOUND', 404, 'Not found');
  return parsed.data;
};
const actorOf = (req: Request): Actor => {
  const auth = req.auth;
  if (!auth) throw new AppError('UNAUTHENTICATED', 401, 'Authentication required');
  return { companyId: auth.companyId, userId: auth.userId };
};

export const createItemRouter = (deps: ItemDeps, requirePermission: RequirePermission): Router => {
  const router = Router();

  router.get('/items', requirePermission('inventory.item.read'), async (req, res) => {
    const { data, meta } = await listItems(
      deps,
      actorOf(req),
      parseInput(itemListQuerySchema, req.query),
    );
    res.json({ data, meta });
  });

  // قبل /items/:id كي لا يُفسَّر «by-barcode» معرّفاً. Declared before /items/:id so "by-barcode" is not read as an id.
  router.get(
    '/items/by-barcode/:barcode',
    requirePermission('inventory.item.read'),
    async (req, res) => {
      const barcode = String(req.params['barcode']);
      if (!BARCODE_PATTERN.test(barcode)) throw new AppError('NOT_FOUND', 404, 'Item not found');
      res.json({ data: await getItemByBarcode(deps, actorOf(req), barcode), meta: {} });
    },
  );

  // تصدير الكتالوج بأعمدة الاستيراد (قبل /items/:id). Catalog export in import columns (before /items/:id).
  router.get('/items/export', requirePermission('inventory.item.read'), async (req, res) => {
    res
      .type('text/csv; charset=utf-8')
      .setHeader('Content-Disposition', 'attachment; filename="items-catalog.csv"');
    res.send(await exportItemsCsv(deps, actorOf(req)));
  });

  // قالب الاستيراد (قبل /items/:id): CSV أو Excel بنفس الأعمدة العربية والأمثلة.
  // The import template (before /items/:id): CSV or Excel, same Arabic columns and examples.
  router.get('/items/import/template', requirePermission('inventory.item.import'), (req, res) => {
    if (req.query['format'] === 'xlsx') {
      res
        .type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
        .setHeader('Content-Disposition', 'attachment; filename="items-template.xlsx"');
      res.send(itemsTemplateXlsx());
      return;
    }
    res
      .type('text/csv; charset=utf-8')
      .setHeader('Content-Disposition', 'attachment; filename="items-template.csv"');
    res.send(ITEMS_IMPORT_TEMPLATE);
  });

  // قالب ملف الدورة بالأعمدة الـ13: CSV أو Excel بنفس الأعمدة. The cycle-file template with the 13 columns: CSV or Excel, same columns.
  router.get(
    '/items/import/cycle-template',
    requirePermission('inventory.item.import'),
    (req, res) => {
      if (req.query['format'] === 'xlsx') {
        res
          .type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
          .setHeader('Content-Disposition', 'attachment; filename="cycle-template.xlsx"');
        res.send(
          writeXlsx([
            {
              name: 'الأصناف',
              rows: [
                [...CYCLE_IMPORT_HEADERS],
                [
                  '6281034904807',
                  'مياه معدنية طبيعية 330 مل',
                  'مصنع مياه الهناء',
                  'المشروبات والعصائر',
                  150,
                  'عبوة',
                  '2055',
                  'صندوق',
                  24,
                  '6281034904999',
                  '',
                  '',
                  '',
                ],
              ],
              rtl: true,
              freezeRows: 1,
              boldRows: [0],
            },
          ]),
        );
        return;
      }
      res
        .type('text/csv; charset=utf-8')
        .setHeader('Content-Disposition', 'attachment; filename="cycle-template.csv"');
      res.send(CYCLE_IMPORT_TEMPLATE);
    },
  );

  // الجسم ملف خام CSV أو Excel بنفس الأعمدة؛ المحلل خاص بهذا المسار كي لا يرفع حد JSON العام (1mb).
  // The body is a raw CSV or Excel file with the same columns; the parser is route-level so the global JSON limit (1mb) stays.
  router.post(
    '/items/import',
    requirePermission('inventory.item.import'),
    raw({ type: () => true, limit: IMPORT_MAX_BYTES }),
    async (req, res) => {
      if (!Buffer.isBuffer(req.body) || req.body.length === 0)
        throw new AppError('UNSUPPORTED_MEDIA_TYPE', 415, 'Send the CSV or Excel file as the body');
      const q = parseInput(importQuerySchema, req.query);
      try {
        const data = await importItems(
          deps,
          actorOf(req),
          parseItemsRows(tableFromUpload(req.body)),
          {
            mode: q.mode,
            skipInvalid: q.skipInvalid === 'true',
            hideAbsent: q.hideAbsent === 'true',
          },
        );
        res.json({ data, meta: {} });
      } catch (err) {
        if (err instanceof ImportFileError)
          throw new AppError(`IMPORT_${err.code}`, 422, err.message, err.details);
        throw err;
      }
    },
  );

  router.post('/items', requirePermission('inventory.item.create'), async (req, res) => {
    const input = parseInput(createItemSchema, req.body);
    res.status(201).json({ data: await createItem(deps, actorOf(req), input), meta: {} });
  });

  // حذف جماعي (بالمعرّفات أو بالفلتر مع عدد متوقع). يسبق /items/:id كي لا يُفهم bulk-delete معرّفاً.
  // Bulk delete (by ids or by filter with an expected count). Declared before /items/:id so bulk-delete is not read as an id.
  router.post(
    '/items/bulk-delete',
    requirePermission('inventory.item.delete'),
    async (req, res) => {
      const input = parseInput(bulkDeleteItemsSchema, req.body);
      res.json({ data: await bulkDeleteItems(deps, actorOf(req), input), meta: {} });
    },
  );

  router.get('/items/:id', requirePermission('inventory.item.read'), async (req, res) => {
    res.json({ data: await getItem(deps, actorOf(req), idParam(req)), meta: {} });
  });

  router.patch('/items/:id', requirePermission('inventory.item.update'), async (req, res) => {
    const input = parseInput(updateItemSchema, req.body);
    res.json({ data: await updateItem(deps, actorOf(req), idParam(req), input), meta: {} });
  });

  router.post(
    '/items/:id/barcodes',
    requirePermission('inventory.item.update'),
    async (req, res) => {
      const input = parseInput(addItemBarcodeSchema, req.body);
      res.status(201).json({
        data: await addItemBarcode(deps, actorOf(req), idParam(req), input.barcode),
        meta: {},
      });
    },
  );

  router.delete(
    '/items/:id/barcodes/:barcodeId',
    requirePermission('inventory.item.update'),
    async (req, res) => {
      const barcodeId = z.uuid().safeParse(req.params['barcodeId']);
      if (!barcodeId.success) throw new AppError('NOT_FOUND', 404, 'Item not found');
      res.json({
        data: await removeItemBarcode(deps, actorOf(req), idParam(req), barcodeId.data),
        meta: {},
      });
    },
  );

  // قوالب الوحدات على مستوى الشركة (شاشة الوحدات). Company-level unit templates (the Units screen).
  router.get('/unit-templates', requirePermission('inventory.item.read'), async (req, res) => {
    res.json({ data: await listUnitTemplates(deps, actorOf(req)), meta: {} });
  });
  router.post('/unit-templates', requirePermission('inventory.item.update'), async (req, res) => {
    const input = parseInput(createUnitTemplateSchema, req.body);
    res.status(201).json({ data: await createUnitTemplate(deps, actorOf(req), input), meta: {} });
  });
  router.patch(
    '/unit-templates/:id',
    requirePermission('inventory.item.update'),
    async (req, res) => {
      const input = parseInput(updateUnitTemplateSchema, req.body);
      res.json({
        data: await updateUnitTemplate(deps, actorOf(req), idParam(req), input),
        meta: {},
      });
    },
  );
  router.delete(
    '/unit-templates/:id',
    requirePermission('inventory.item.update'),
    async (req, res) => {
      await deleteUnitTemplate(deps, actorOf(req), idParam(req));
      res.json({ data: { deleted: true }, meta: {} });
    },
  );
  // تطبيق قالب على صنف ينشئ وحدة تعبئة بمعامل قابل للتعديل وباركود اختياري.
  // Applying a template to an item creates a pack unit with an editable factor and optional barcode.
  router.post(
    '/unit-templates/:id/apply',
    requirePermission('inventory.item.update'),
    async (req, res) => {
      const input = parseInput(applyUnitTemplateSchema, req.body);
      res.json({
        data: await applyUnitTemplate(deps, actorOf(req), idParam(req), input),
        meta: {},
      });
    },
  );

  router.delete('/items/:id', requirePermission('inventory.item.delete'), async (req, res) => {
    await deleteItem(deps, actorOf(req), idParam(req));
    res.json({ data: { deleted: true }, meta: {} });
  });

  return router;
};
