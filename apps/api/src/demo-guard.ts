// حارس البذرة التجريبية: على الإنتاج الذي يحوي شركة حقيقية لا تعمل إلا بتأكيد صريح،
// حتى لا تُنشأ شركة demo بكلمة معروفة على خادم حقيقي بالخطأ. قاعدة نظيفة بلا شركات
// حقيقية (كقاعدة CI) تمر دون تأكيد. الشركة نفسها معزولة بـ is_demo وRLS دائماً.
// Demo-seed guard: on production holding a real company it runs only with explicit
// confirmation, so a demo company with a public password is never created on a real
// server by accident. A clean database with no real companies (like CI) passes without
// confirmation. The company itself is always isolated by is_demo and RLS.
export const assertDemoSeedAllowed = (
  nodeEnv: string,
  env: NodeJS.ProcessEnv = process.env,
  hasRealCompany = true,
): void => {
  if (nodeEnv === 'production' && hasRealCompany && env['ALLOW_DEMO_SEED'] !== 'demo') {
    throw new Error(
      'Refusing demo seed in production. Set ALLOW_DEMO_SEED=demo explicitly to confirm.',
    );
  }
};
