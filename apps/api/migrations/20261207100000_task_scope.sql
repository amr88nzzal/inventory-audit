-- نطاق المهمة: قائمتا فئات وموردين اختياريتان تحصران الأصناف المطلوبة. NULL = بلا حصر. داخل القائمة أي قيمة تكفي (OR)، وبين القائمتين يلزم الاثنان (AND).
-- Task scope: optional category and supplier lists narrowing the items a task covers. NULL = no restriction. Inside a list any value matches (OR); between the two lists both must match (AND).
-- Expand فقط: عمودان جديدان قابلان للإفراغ، فلا أثر على المهام الحالية. Expand only: two nullable columns, so existing tasks are unaffected.
ALTER TABLE audit_tasks
  ADD COLUMN scope_categories text[] CHECK (scope_categories IS NULL OR cardinality(scope_categories) BETWEEN 1 AND 50),
  ADD COLUMN scope_suppliers  text[] CHECK (scope_suppliers IS NULL OR cardinality(scope_suppliers) BETWEEN 1 AND 50);
