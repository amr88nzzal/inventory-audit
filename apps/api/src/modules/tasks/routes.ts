import {
  BALANCES_IMPORT_TEMPLATE,
  IMPORT_MAX_BYTES,
  ImportFileError,
  assignableUsersQuerySchema,
  itemSearchQuerySchema,
  createTaskSchema,
  paginationSchema,
  scanBatchSchema,
  scanListQuerySchema,
  approveVarianceSchema,
  closeTaskSchema,
  recountRequestSchema,
  idempotencyKeySchema,
  taskResultsQuerySchema,
  taskListQuerySchema,
  parseBalancesRows,
  taskTransitionSchema,
  updateTaskSchema,
} from '@inventory/shared';
import { Router, raw } from 'express';
import type { Request } from 'express';
import { z } from 'zod';
import { AppError } from '../../errors';
import { parseInput } from '../../validation';
import type { PermissionService, RequirePermission } from '../rbac';
import { tableFromUpload } from '../import-file';
import { listBalances, uploadBalances } from './balances';
import { cycleImport } from './cycle-import';
import { exportTaskPdf, exportTaskReport } from './reports';
import type { ReportKind } from './reports';
import { scopeOptions } from './scope-options';
import { approveVariance, listVarianceApprovals } from './approvals';
import { closeTask } from './close';
import { listRecounts, myRecounts, requestRecounts } from './recounts';
import { exportReconciliation, exportResults, taskResults, unknownBarcodes } from './results';
import { lookupBarcode, searchItemsForCount } from './lookup';
import { listScans, submitScans } from './scans';
import { taskSummary } from './summary';
import {
  cancelTask,
  createTask,
  getTask,
  listAssignableUsers,
  listTasks,
  startTask,
  updateTask,
} from './service';
import type { Actor, TaskDeps } from './service';

const uuidSchema = z.uuid();
const uploadQuerySchema = z
  .object({
    mode: z.enum(['preview', 'apply']).default('preview'),
    skipInvalid: z.enum(['true', 'false']).default('false'),
    hideAbsent: z.enum(['true', 'false']).default('false'),
  })
  .strict();
const balancesQuerySchema = paginationSchema.extend({ q: z.string().trim().max(100).optional() });
// معرّف غير صالح = سجل غير موجود (404). A malformed id is a missing record (404).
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

export const createTaskRouter = (
  deps: TaskDeps,
  permissions: PermissionService,
  requirePermission: RequirePermission,
): Router => {
  const router = Router();
  // من يملك read_all يرى كل المهام؛ غيره لا يرى إلا ما أُسند إليه. read_all sees every task; others only their own.
  const seesAll = async (req: Request): Promise<boolean> =>
    (await permissions.forUser(actorOf(req))).has('inventory.task.read_all');

  router.get('/tasks', requirePermission('inventory.task.read'), async (req, res) => {
    const query = parseInput(taskListQuerySchema, req.query);
    const { data, meta } = await listTasks(deps, actorOf(req), query, await seesAll(req));
    res.json({ data, meta });
  });

  // ملخص اللوحة الرئيسية؛ قبل /tasks/:id. The home dashboard summary; before /tasks/:id.
  router.get('/tasks/summary', requirePermission('inventory.task.read'), async (req, res) => {
    res.json({ data: await taskSummary(deps, actorOf(req), await seesAll(req)), meta: {} });
  });

  // خيارات نطاق المهمة (فئات وموردون)؛ قبل /tasks/:id. Task scope options (categories and suppliers); before /tasks/:id.
  router.get(
    '/tasks/scope-options',
    requirePermission('inventory.task.read_all'),
    async (req, res) => {
      res.json({ data: await scopeOptions(deps, actorOf(req)), meta: {} });
    },
  );

  // قبل /tasks/:id كي لا يُفهم الاسم معرّفاً. Before /tasks/:id so the name is never read as an id.
  router.get(
    '/tasks/assignable-users',
    requirePermission('inventory.task.read_all'),
    async (req, res) => {
      const q = parseInput(assignableUsersQuerySchema, req.query);
      res.json({ data: await listAssignableUsers(deps, actorOf(req), q.warehouseId), meta: {} });
    },
  );

  router.post('/tasks', requirePermission('inventory.task.create'), async (req, res) => {
    const input = parseInput(createTaskSchema, req.body);
    res
      .status(201)
      .json({ data: await createTask(deps, actorOf(req), input, await seesAll(req)), meta: {} });
  });

  // قالب لقطة الرصيد (مساران بعد /tasks فلا يلتبس بـ :id). The balances template (two segments, so it never collides with :id).
  router.get(
    '/tasks/balances/template',
    requirePermission('inventory.task.balances'),
    (_req, res) => {
      res
        .type('text/csv; charset=utf-8')
        .setHeader('Content-Disposition', 'attachment; filename="task-balances-template.csv"');
      res.send(BALANCES_IMPORT_TEMPLATE);
    },
  );

  router.post(
    '/tasks/:id/balances',
    requirePermission('inventory.task.balances'),
    raw({ type: () => true, limit: IMPORT_MAX_BYTES }),
    async (req, res) => {
      if (!Buffer.isBuffer(req.body) || req.body.length === 0)
        throw new AppError('UNSUPPORTED_MEDIA_TYPE', 415, 'Send the CSV or Excel file as the body');
      const q = parseInput(uploadQuerySchema, req.query);
      try {
        const data = await uploadBalances(
          deps,
          actorOf(req),
          idParam(req),
          parseBalancesRows(tableFromUpload(req.body)),
          { mode: q.mode, skipInvalid: q.skipInvalid === 'true' },
        );
        res.json({ data, meta: {} });
      } catch (err) {
        if (err instanceof ImportFileError)
          throw new AppError(`IMPORT_${err.code}`, 422, err.message, err.details);
        throw err;
      }
    },
  );

  router.get('/tasks/:id/balances', requirePermission('inventory.task.read'), async (req, res) => {
    const q = parseInput(balancesQuerySchema, req.query);
    const { data, meta } = await listBalances(
      deps,
      actorOf(req),
      idParam(req),
      await seesAll(req),
      q,
    );
    res.json({ data, meta });
  });

  // استيراد الدورة: ملف المحاسبة الواحد (CSV/Excel، 13 عموداً) يحدّث الأصناف ويربط لقطة الأرصدة
  // بالمهمة المسودة ذرّياً؛ يشترط صلاحيتي الاستيراد والأرصدة معاً.
  // Cycle import: the one accounting file (CSV/Excel, 13 columns) updates items and binds the balance
  // snapshot to the draft task atomically; it requires both the import and balances permissions.
  router.post(
    '/tasks/:id/cycle-import',
    requirePermission('inventory.item.import', 'inventory.task.balances'),
    raw({ type: () => true, limit: IMPORT_MAX_BYTES }),
    async (req, res) => {
      if (!Buffer.isBuffer(req.body) || req.body.length === 0)
        throw new AppError('UNSUPPORTED_MEDIA_TYPE', 415, 'Send the CSV or Excel file as the body');
      const q = parseInput(uploadQuerySchema, req.query);
      try {
        const data = await cycleImport(
          deps,
          actorOf(req),
          idParam(req),
          tableFromUpload(req.body),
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

  // تقارير Excel الثلاثة منفصلة أو مجمّعة؛ للمشرف فقط لأنها تكشف الرصيد النظري.
  // The three Excel reports, separate or combined; supervisor-only because they reveal theoretical balances.
  router.get(
    '/tasks/:id/reports/:kind',
    requirePermission('inventory.task.read_all'),
    async (req, res) => {
      const kind = String(req.params['kind']) as ReportKind | 'pdf';
      if (kind === 'pdf') {
        const out = await exportTaskPdf(deps, actorOf(req), idParam(req));
        res
          .type('application/pdf')
          .setHeader('Content-Disposition', `attachment; filename="${out.filename}"`)
          .setHeader('Cache-Control', 'no-store');
        res.send(out.pdf);
        return;
      }
      if (!['summary', 'readings', 'uncounted', 'combined'].includes(kind))
        throw new AppError('NOT_FOUND', 404, 'Not found');
      const out = await exportTaskReport(deps, actorOf(req), idParam(req), kind);
      res
        .type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
        .setHeader('Content-Disposition', `attachment; filename="${out.filename}"`)
        .setHeader('Cache-Control', 'no-store');
      res.send(out.xlsx);
    },
  );

  // استقبال المسح: كل حدث يحمل معرّفه (مفتاح عدم التكرار)، والنتيجة لكل حدث. Scan ingest: each event carries its own id (idempotency key); the result is per event.
  router.post('/tasks/:id/scans', requirePermission('inventory.task.scan'), async (req, res) => {
    const id = idParam(req);
    const batch = parseInput(scanBatchSchema, req.body);
    res.json({
      data: await submitScans(deps, actorOf(req), id, batch, await seesAll(req)),
      meta: {},
    });
  });

  // بطاقة الصنف قبل التسجيل (للعدّاد المسند فقط). The item card before saving (assigned counters only).
  router.get(
    '/tasks/:id/lookup/:barcode',
    requirePermission('inventory.task.scan'),
    async (req, res) => {
      const data = await lookupBarcode(
        deps,
        actorOf(req),
        idParam(req),
        String(req.params['barcode']),
        await seesAll(req),
      );
      res.json({ data, meta: {} });
    },
  );

  // بحث يدوي عن صنف (باركود تالف). Manual item search (damaged barcode).
  router.get(
    '/tasks/:id/item-search',
    requirePermission('inventory.task.scan'),
    async (req, res) => {
      const q = parseInput(itemSearchQuerySchema, req.query);
      res.json({
        data: await searchItemsForCount(deps, actorOf(req), idParam(req), q.q, await seesAll(req)),
        meta: {},
      });
    },
  );

  router.get('/tasks/:id/scans', requirePermission('inventory.task.read'), async (req, res) => {
    const q = parseInput(scanListQuerySchema, req.query);
    const { data, meta } = await listScans(deps, actorOf(req), idParam(req), await seesAll(req), q);
    res.json({ data, meta });
  });

  // إعادة العدّ: يطلبها المشرف لمراجع ثانٍ، ويرى المراجع ما عليه دون أي رصيد. طلبها يكشف المعلَّم بالفرق،
  // فتشترط read_all مع صلاحية الفعل. Recount: a supervisor asks a second reviewer, who sees what to count
  // with no balance attached. Asking reveals what the variance flagged, so read_all is required with the action.
  router.post(
    '/tasks/:id/recounts',
    requirePermission('inventory.task.recount', 'inventory.task.read_all'),
    async (req, res) => {
      const id = idParam(req);
      const input = parseInput(recountRequestSchema, req.body);
      res.json({ data: await requestRecounts(deps, actorOf(req), id, input), meta: {} });
    },
  );

  router.get(
    '/tasks/:id/recounts',
    requirePermission('inventory.task.read_all'),
    async (req, res) => {
      const q = parseInput(paginationSchema, req.query);
      const { data, meta } = await listRecounts(deps, actorOf(req), idParam(req), q);
      res.json({ data, meta });
    },
  );

  router.get(
    '/tasks/:id/my-recounts',
    requirePermission('inventory.task.scan'),
    async (req, res) => {
      res.json({ data: await myRecounts(deps, actorOf(req), idParam(req)), meta: {} });
    },
  );

  // الإغلاق عملية حرجة: ترويسة Idempotency-Key إلزامية فتكرار الطلب بعد انقطاع لا يغلق مرتين.
  // Closing is critical: the Idempotency-Key header is required so a retry after a drop cannot close twice.
  // الإغلاق يقرأ الفرق ويقرّ المعلَّم، فيشترط read_all مع صلاحية الإغلاق.
  // Closing reads the variance and acknowledges flagged items, so read_all is required with the close permission.
  router.post(
    '/tasks/:id/close',
    requirePermission('inventory.task.close', 'inventory.task.read_all'),
    async (req, res) => {
      const id = idParam(req);
      const key = idempotencyKeySchema.safeParse(req.header('Idempotency-Key'));
      if (!key.success)
        throw new AppError(
          'IDEMPOTENCY_KEY_REQUIRED',
          400,
          'The Idempotency-Key header is required (8-100 letters, digits, - or _)',
        );
      const input = parseInput(closeTaskSchema, req.body);
      const out = await closeTask(deps, actorOf(req), id, input, key.data, await seesAll(req));
      if (out.replayed) res.setHeader('Idempotent-Replay', 'true');
      res.json({ data: out.task, meta: {} });
    },
  );

  // نتائج الجرد للمشرف فقط (read_all): تكشف الرصيد النظري فلا تُعطى لموظف العد الأعمى.
  // Results are supervisor-only (read_all): they reveal the theoretical balance, so a blind-count employee never gets them.
  router.get(
    '/tasks/:id/results',
    requirePermission('inventory.task.read_all'),
    async (req, res) => {
      const q = parseInput(taskResultsQuerySchema, req.query);
      const { data, meta } = await taskResults(deps, actorOf(req), idParam(req), q);
      res.json({ data, meta });
    },
  );

  // تصدير CSV بنفس الفلاتر دون ترقيم؛ للمشرف فقط لأنه يكشف الرصيد النظري كالنتائج.
  // CSV export with the same filters and no paging; supervisor-only because it reveals the theoretical balance like the results.
  router.get(
    '/tasks/:id/results/export',
    requirePermission('inventory.task.read_all'),
    async (req, res) => {
      const q = parseInput(taskResultsQuerySchema, req.query);
      const out = await exportResults(deps, actorOf(req), idParam(req), q);
      res
        .type('text/csv; charset=utf-8')
        .setHeader('Content-Disposition', `attachment; filename="task-${out.taskNo}-results.csv"`)
        .setHeader('Cache-Control', 'no-store');
      res.send(out.csv);
    },
  );

  // ملف التسوية للمحاسبة/ERP: للمهمة المغلقة فقط وللمشرف (يكشف الرصيد النظري والأسعار).
  // Reconciliation file for accounting/ERP: closed tasks only, supervisor-only (it reveals theoretical balances and prices).
  router.get(
    '/tasks/:id/reconciliation/export',
    requirePermission('inventory.task.read_all'),
    async (req, res) => {
      const out = await exportReconciliation(deps, actorOf(req), idParam(req));
      res
        .type('text/csv; charset=utf-8')
        .setHeader(
          'Content-Disposition',
          `attachment; filename="task-${out.taskNo}-reconciliation.csv"`,
        )
        .setHeader('Cache-Control', 'no-store');
      res.send(out.csv);
    },
  );

  // الفروقات الكبيرة وحالة اعتمادها (للمشرف). Large variances and their approval state (supervisors).
  router.get(
    '/tasks/:id/variance-approvals',
    requirePermission('inventory.task.read_all'),
    async (req, res) => {
      res.json({ data: await listVarianceApprovals(deps, actorOf(req), idParam(req)), meta: {} });
    },
  );

  // اعتماد فرق صنف بسبب من القائمة؛ صلاحية مستقلة عن الإغلاق، وتشترط read_all لأن الاعتماد على فرق مرئي.
  // Approve an item's variance with a listed reason; a permission apart from closing, and read_all is required
  // because the approval acts on a visible variance.
  router.post(
    '/tasks/:id/variance-approvals',
    requirePermission('inventory.task.approve_variance', 'inventory.task.read_all'),
    async (req, res) => {
      const input = parseInput(approveVarianceSchema, req.body);
      res.json({ data: await approveVariance(deps, actorOf(req), idParam(req), input), meta: {} });
    },
  );

  router.get(
    '/tasks/:id/results/unknown',
    requirePermission('inventory.task.read_all'),
    async (req, res) => {
      const q = parseInput(paginationSchema, req.query);
      const { data, meta } = await unknownBarcodes(deps, actorOf(req), idParam(req), q);
      res.json({ data, meta });
    },
  );

  router.get('/tasks/:id', requirePermission('inventory.task.read'), async (req, res) => {
    res.json({
      data: await getTask(deps, actorOf(req), idParam(req), await seesAll(req)),
      meta: {},
    });
  });

  router.patch('/tasks/:id', requirePermission('inventory.task.update'), async (req, res) => {
    const input = parseInput(updateTaskSchema, req.body);
    res.json({
      data: await updateTask(deps, actorOf(req), idParam(req), input, await seesAll(req)),
      meta: {},
    });
  });

  router.post('/tasks/:id/start', requirePermission('inventory.task.start'), async (req, res) => {
    const { version } = parseInput(taskTransitionSchema, req.body);
    res.json({
      data: await startTask(deps, actorOf(req), idParam(req), version, await seesAll(req)),
      meta: {},
    });
  });

  router.post('/tasks/:id/cancel', requirePermission('inventory.task.cancel'), async (req, res) => {
    const { version } = parseInput(taskTransitionSchema, req.body);
    res.json({
      data: await cancelTask(deps, actorOf(req), idParam(req), version, await seesAll(req)),
      meta: {},
    });
  });

  return router;
};
