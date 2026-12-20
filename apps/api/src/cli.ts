import { createApp } from './app';
import { loadConfig } from './config';
import { writeDemoImportFiles } from './demo-files';
import { writeItemsTemplateFiles } from './items-template';
import { assertDemoSeedAllowed } from './demo-guard';
import { seedDemoWorkflow } from './demo-workflow';
import { createDb, provisionAppLogin, runMigrations, withPlatform } from './db';
import { resetDemo, seedDemo } from './modules/demo';
import { createPlatformAdmin, resetPlatformAdmin } from './modules/platform';

// أوامر تشغيلية تُنفَّذ على الخادم (الخيار الأول لإنشاء مدير المنصة):
//   node dist/cli.js create-platform-admin <username>   [PLATFORM_CLI_PASSWORD في البيئة]
//   node dist/cli.js reset-platform-admin  <username>   [PLATFORM_CLI_PASSWORD في البيئة]
// كلمة المرور تُقرأ من البيئة لا من سطر الأوامر كي لا تُحفظ في تاريخ الصدفة (history).
// Operational commands run on the server (the first option for creating the platform admin).
// The password is read from the environment, not the command line, so it never lands in shell history.

const USAGE =
  'Usage: PLATFORM_CLI_PASSWORD=... node dist/cli.js <create-platform-admin|reset-platform-admin> <username>\n       node dist/cli.js <seed-demo|reset-demo>\n       DATABASE_ADMIN_URL=... [APP_DB_PASSWORD=...] node dist/cli.js <migrate|post-migrate>';

const main = async (): Promise<number> => {
  const [command, username] = process.argv.slice(2);
  // أوامر النشر (تعمل بحساب المالك في حاوية migrate): migrate ثم post-migrate. آمنة لإعادة التشغيل.
  // Deploy commands (run as the owner in the migrate container): migrate, then post-migrate. Safe to re-run.
  if (command === 'migrate') {
    const url = process.env['DATABASE_ADMIN_URL'];
    if (!url) throw new Error('DATABASE_ADMIN_URL is required');
    const result = await runMigrations(url);
    console.log(`migrate: ${JSON.stringify(result)}`);
    return 0;
  }
  if (command === 'post-migrate') {
    const url = process.env['DATABASE_ADMIN_URL'];
    const password = process.env['APP_DB_PASSWORD'];
    if (!url || !password) throw new Error('DATABASE_ADMIN_URL and APP_DB_PASSWORD are required');
    const db = createDb(url, { max: 1 });
    try {
      await provisionAppLogin(db, password);
      console.log('post-migrate: app login role configured');
      return 0;
    } finally {
      await db.destroy();
    }
  }
  // أوامر الشركة التجريبية لا تحتاج كلمة مرور (كلمتها معروفة ومنشورة في الدليل).
  // Demo commands need no password (the demo password is public, in the guide).
  if (command === 'demo-import-files') {
    const files = await writeDemoImportFiles(username ?? 'docs/demo-data');
    console.log(`Demo import files: ${files.csv}, ${files.xlsx}`);
    return 0;
  }
  // نموذج استيراد الأصناف CSV وExcel بنفس الأعمدة العربية والأمثلة.
  // The items import template as CSV and Excel with the same Arabic columns and examples.
  if (command === 'items-import-template') {
    const files = await writeItemsTemplateFiles(username ?? 'docs');
    console.log(`Items import template: ${files.csv}, ${files.xlsx}`);
    return 0;
  }
  if (command === 'seed-demo' || command === 'reset-demo') {
    const config = loadConfig();
    const db = createDb(config.databaseUrl, { max: 2 });
    try {
      // حارس الإنتاج يحتاج معرفة وجود شركة حقيقية: دور المنصة يقرأ الشركات كلها.
      // The production guard needs to know whether a real company exists: the platform role reads all companies.
      const realCompany = await withPlatform(db, (trx) =>
        trx
          .selectFrom('companies')
          .select('id')
          .where('is_demo', '=', false)
          .where('deleted_at', 'is', null)
          .executeTakeFirst(),
      );
      assertDemoSeedAllowed(config.nodeEnv, process.env, Boolean(realCompany));
      const deps = { db, logN: config.passwordHashLogN };
      const r = command === 'seed-demo' ? await seedDemo(deps) : await resetDemo(deps);
      console.log(
        `${command === 'seed-demo' ? 'Seeded' : 'Reset'} demo company "${r.companyCode}" ` +
          `(${r.createdCompany ? 'created' : 'already existed'}): ${r.usernames.join(', ')}`,
      );
      // بيانات سير العمل عبر خادم مؤقت داخل العملية على منفذ حرّ (لا يحتاج خادماً يعمل). Workflow data through a throwaway in-process server on a free port.
      const server = createApp({ db, config }).listen(0, '127.0.0.1');
      try {
        await new Promise<void>((resolve) => server.once('listening', resolve));
        const addr = server.address();
        const port = typeof addr === 'object' && addr ? addr.port : 0;
        const w = await seedDemoWorkflow(`http://127.0.0.1:${port}`);
        console.log(
          `Demo workflow: tasks created ${w.tasks.length}, pending items created ${w.pending.length}, skipped ${w.skipped.length}`,
        );
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
      return 0;
    } finally {
      await db.destroy();
    }
  }
  const password = process.env['PLATFORM_CLI_PASSWORD'] ?? '';
  if (!command || !username || !password) {
    console.error(USAGE);
    return 2;
  }

  const config = loadConfig();
  const db = createDb(config.databaseUrl, { max: 2 });
  try {
    if (command === 'create-platform-admin') {
      await createPlatformAdmin({ db, config }, { username, password });
      console.log(`Created platform admin "${username}". Sign in to enroll the authenticator app.`);
      return 0;
    }
    if (command === 'reset-platform-admin') {
      const found = await resetPlatformAdmin({ db, config }, username, password);
      if (!found) {
        console.error(`No platform admin named "${username}".`);
        return 1;
      }
      console.log(
        `Reset "${username}": temporary password set, authenticator cleared, sessions voided.`,
      );
      return 0;
    }
    console.error(USAGE);
    return 2;
  } finally {
    await db.destroy();
  }
};

main()
  .then((code) => process.exit(code))
  .catch((err: unknown) => {
    // رسالة الخطأ فقط (لا تتضمن كلمة المرور). The error message only (it never contains the password).
    console.error(`Failed: ${(err as Error).message}`);
    process.exit(1);
  });
