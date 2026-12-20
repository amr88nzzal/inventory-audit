// حارس البذرة التجريبية: على الإنتاج لا تعمل إلا بتأكيد صريح، حتى لا تُنشأ شركة demo
// بكلمة معروفة على خادم حقيقي بالخطأ. الشركة نفسها معزولة بـ is_demo وRLS دائماً.
// Demo-seed guard: in production it runs only with explicit confirmation, so a demo company
// with a public password is never created on a real server by accident. The company itself is
// always isolated by is_demo and RLS.
export const assertDemoSeedAllowed = (
  nodeEnv: string,
  env: NodeJS.ProcessEnv = process.env,
): void => {
  if (nodeEnv === 'production' && env['ALLOW_DEMO_SEED'] !== 'demo') {
    throw new Error(
      'Refusing demo seed in production. Set ALLOW_DEMO_SEED=demo explicitly to confirm.',
    );
  }
};
