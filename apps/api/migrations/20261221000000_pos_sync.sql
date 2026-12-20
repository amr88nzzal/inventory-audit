-- ربط نقطة البيع (Orcastra): إعدادات اتصال لكل شركة بمفتاح مشفّر، وروابط معرّف
-- خارجي ثابت لكل كيان مُزامَن فإعادة المزامنة تحدّث ولا تضاعف، وسجل تشغيلات.
-- POS (Orcastra) integration: per-company connection settings with an encrypted
-- key, stable external-id links per synced entity so re-sync updates instead of
-- duplicating, and a run log. Spec: docs/pos-integration-orcastra-ar.md.

CREATE TABLE pos_connections (
  company_id   uuid PRIMARY KEY REFERENCES companies (id),
  base_url     text NOT NULL CHECK (length(btrim(base_url)) BETWEEN 1 AND 300),
  -- مفتاح API مشفّر AES-256-GCM (ENCRYPTION_KEYS)، لا نص صريح أبداً.
  -- The API key, AES-256-GCM encrypted (ENCRYPTION_KEYS), never plaintext.
  api_key_enc  text NOT NULL,
  api_key_hint text NOT NULL CHECK (length(api_key_hint) <= 4),
  enabled      boolean NOT NULL DEFAULT true,
  tenant_name  text,
  last_test_at timestamptz,
  last_test_ok boolean,
  last_sync_at timestamptz,
  last_status  text,
  version      integer NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid,
  updated_by   uuid
);

CREATE TABLE pos_entity_links (
  id            uuid PRIMARY KEY,
  company_id    uuid NOT NULL REFERENCES companies (id),
  entity_type   text NOT NULL CHECK (entity_type IN ('warehouse', 'unit', 'category', 'supplier', 'item')),
  -- معرّف نقطة البيع الثابت؛ للصنف ذي الأنواع: itemId:variantId.
  -- The POS stable id; for a variant item: itemId:variantId.
  external_id   text NOT NULL CHECK (length(btrim(external_id)) BETWEEN 1 AND 220),
  external_code text,
  -- الصف المحلي المقابل؛ الفئة والمورد اسمان على الصنف فلا صف لهما (local_name).
  -- The local row; category/supplier are names on items, so local_name instead.
  local_id      uuid,
  local_name    text,
  content_hash  text NOT NULL,
  last_synced_at timestamptz NOT NULL DEFAULT now(),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX pos_entity_links_external_uq
  ON pos_entity_links (company_id, entity_type, external_id);
CREATE INDEX pos_entity_links_local_idx
  ON pos_entity_links (company_id, entity_type, local_id) WHERE local_id IS NOT NULL;

CREATE TABLE pos_sync_runs (
  id          uuid PRIMARY KEY,
  company_id  uuid NOT NULL REFERENCES companies (id),
  kind        text NOT NULL CHECK (kind IN ('test', 'preview', 'apply', 'balances')),
  status      text NOT NULL CHECK (status IN ('ok', 'failed')),
  counts      jsonb,
  error       text,
  started_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  created_by  uuid
);
CREATE INDEX pos_sync_runs_company_idx ON pos_sync_runs (company_id, started_at DESC);

-- مصدر الصنف: مزامنة نقطة البيع مصدر ثالث بجانب اليدوي والاستيراد.
-- Item source: POS sync is a third source beside manual and import.
ALTER TABLE items DROP CONSTRAINT items_source_check;
ALTER TABLE items ADD CONSTRAINT items_source_check
  CHECK (source IN ('manual', 'import', 'pos'));

ALTER TABLE pos_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos_connections FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON pos_connections
  FOR ALL TO inventory_app
  USING (company_id = app_company_id())
  WITH CHECK (company_id = app_company_id());
GRANT SELECT, INSERT, UPDATE ON pos_connections TO inventory_app;

ALTER TABLE pos_entity_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos_entity_links FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON pos_entity_links
  FOR ALL TO inventory_app
  USING (company_id = app_company_id())
  WITH CHECK (company_id = app_company_id());
GRANT SELECT, INSERT, UPDATE ON pos_entity_links TO inventory_app;

ALTER TABLE pos_sync_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos_sync_runs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON pos_sync_runs
  FOR ALL TO inventory_app
  USING (company_id = app_company_id())
  WITH CHECK (company_id = app_company_id());
GRANT SELECT, INSERT, UPDATE ON pos_sync_runs TO inventory_app;
