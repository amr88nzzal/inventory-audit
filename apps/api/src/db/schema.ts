import type { PosSyncRunView } from '@inventory/shared';
import type { ColumnType, Generated, Insertable, Selectable, Updateable } from 'kysely';

// أنواع الجداول بيد بدل توليدها، فهي قليلة الآن. تُحدَّث مع كل تهجيرة.
// Table types are hand-written (few tables for now) and updated with every migration.

// عمود وقت له قيمة افتراضية: يُقرأ Date، ويُدخَل اختيارياً، ويُحدَّث بقيمة.
// A timestamp column with a database default: read as Date, optional on insert, set on update.
type DefaultedTimestamp = ColumnType<Date, Date | string | undefined, Date | string>;

interface AuditColumns {
  version: Generated<number>;
  created_at: DefaultedTimestamp;
  updated_at: DefaultedTimestamp;
  created_by: string | null;
  updated_by: string | null;
  deleted_at: Date | null;
}

export interface CompaniesTable extends AuditColumns {
  id: string;
  name: string;
  /** رمز الدخول (إلزامي). Login code (mandatory). */
  code: string;
  /** شركة تجريبية ببيانات وهمية. A demo company with fake data. */
  is_demo: Generated<boolean>;
}

export interface UsersTable extends AuditColumns {
  id: string;
  company_id: string;
  username: string;
  display_name: string;
  active: Generated<boolean>;
  password_hash: string | null;
  must_change_password: Generated<boolean>;
  password_changed_at: Date | null;
  failed_login_count: Generated<number>;
  locked_until: Date | null;
  last_login_at: Date | null;
}

export interface SessionsTable {
  id: string;
  company_id: string;
  user_id: string;
  user_agent: string | null;
  created_at: DefaultedTimestamp;
  last_used_at: DefaultedTimestamp;
  expires_at: Date;
  revoked_at: Date | null;
  revoked_reason:
    | 'logout'
    | 'logout_all'
    | 'reuse'
    | 'password_changed'
    | 'user_deactivated'
    | 'password_reset'
    | null;
}

export interface RefreshTokensTable {
  id: string;
  company_id: string;
  session_id: string;
  token_hash: string;
  created_at: DefaultedTimestamp;
  expires_at: Date;
  used_at: Date | null;
}

export interface RolesTable extends AuditColumns {
  id: string;
  company_id: string;
  code: string | null;
  name: string;
  description: string | null;
  is_system: Generated<boolean>;
}

export interface RolePermissionsTable {
  role_id: string;
  company_id: string;
  permission: string;
}

export interface UserRolesTable {
  user_id: string;
  role_id: string;
  company_id: string;
  created_at: DefaultedTimestamp;
  created_by: string | null;
}

export interface WarehousesTable extends AuditColumns {
  id: string;
  company_id: string;
  code: string;
  name: string;
  search_text: string;
  active: Generated<boolean>;
}

export interface LocationsTable extends AuditColumns {
  id: string;
  company_id: string;
  warehouse_id: string;
  code: string;
  name: string;
  active: Generated<boolean>;
}

export interface VarianceReasonsTable extends AuditColumns {
  id: string;
  company_id: string;
  name: string;
  active: Generated<boolean>;
}

export interface VarianceSettingsTable {
  company_id: string;
  /** numeric يعود نصاً. numeric comes back as a string. */
  approval_threshold: string | null;
  version: Generated<number>;
  updated_at: DefaultedTimestamp;
  updated_by: string | null;
}

export interface AuditTaskVarianceApprovalsTable {
  task_id: string;
  item_id: string;
  company_id: string;
  reason_id: string;
  note: string | null;
  /** numeric يعود نصاً. numeric comes back as a string. */
  difference: string;
  approved_by: string;
  approved_at: DefaultedTimestamp;
}

export interface AuditTaskCountersTable {
  company_id: string;
  last_no: Generated<number>;
}

export interface AuditTasksTable extends AuditColumns {
  id: string;
  company_id: string;
  task_no: number;
  title: string;
  warehouse_id: string;
  status: Generated<'draft' | 'in_progress' | 'closed' | 'cancelled'>;
  starts_at: Date | null;
  blind_count: Generated<boolean>;
  aggregate_locations: Generated<boolean>;
  notes: string | null;
  started_at: Date | null;
  closed_at: Date | null;
  cancelled_at: Date | null;
  balances_uploaded_at: Date | null;
  balances_uploaded_by: string | null;
  balances_count: Generated<number>;
  tolerance_pct: string | null;
  closed_by: string | null;
  closing_note: string | null;
  scope_categories: string[] | null;
  scope_suppliers: string[] | null;
  last_exported_at: Date | null;
  last_export_kind: string | null;
  last_export_fingerprint: string | null;
}

export interface AuditTaskResultsTable {
  task_id: string;
  item_id: string;
  company_id: string;
  counted: string;
  theoretical: string;
  difference: string;
  difference_pct: string | null;
  status: 'match' | 'over' | 'short';
  applied_tolerance_pct: string;
  flagged_for_recount: boolean;
  round: Generated<number>;
  locations: ColumnType<
    { locationId: string | null; counted: string }[] | null,
    string | null,
    never
  >;
}

export interface AuditRecountsTable {
  id: string;
  company_id: string;
  task_id: string;
  item_id: string;
  round: number;
  assignee_id: string;
  requested_by: string;
  reason: string | null;
  requested_at: DefaultedTimestamp;
}

export interface AuditTaskUnknownTable {
  task_id: string;
  barcode: string;
  company_id: string;
  quantity: string;
  records: number;
}

export interface IdempotencyKeysTable {
  company_id: string;
  user_id: string;
  key: string;
  request_hash: string;
  response: unknown;
  created_at: DefaultedTimestamp;
}

export interface FilesTable {
  id: string;
  company_id: string;
  purpose: string;
  mime: string;
  size_bytes: number;
  sha256: string;
  content: Buffer;
  created_at: DefaultedTimestamp;
  created_by: string;
}

export interface PendingItemsTable extends AuditColumns {
  id: string;
  /** إلزامي في القاعدة (من سجّلها). Mandatory in the database (who registered it). */
  created_by: string;
  company_id: string;
  barcode: string;
  name: string;
  price: string | null;
  note: string | null;
  product_photo_id: string | null;
  barcode_photo_id: string | null;
  status: Generated<string>;
  item_id: string | null;
  /** سياق العدّ (المرحلة 5): كمية عشرية كنص ووحدة ومهمة وموقع ومورد وفئة وحساب.
   * Count context (phase 5): decimal quantity as string, unit, task, location, supplier, category, account. */
  quantity: string | null;
  unit_name: string | null;
  task_id: string | null;
  location_id: string | null;
  supplier: string | null;
  category: string | null;
  account_no: string | null;
  review_note: string | null;
  reviewed_by: string | null;
  reviewed_at: Date | null;
}

export interface TaskScopeLocationsTable {
  task_id: string;
  location_id: string;
  company_id: string;
}

export interface TaskScopeItemsTable {
  task_id: string;
  item_id: string;
  company_id: string;
}

export interface ItemBarcodesTable extends AuditColumns {
  id: string;
  company_id: string;
  item_id: string;
  barcode: string;
}

export interface AuditLogTable {
  id: string;
  company_id: string;
  actor_id: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  details: ColumnType<unknown, string | undefined, never>;
  created_at: DefaultedTimestamp;
}

export interface AuditRecordsTable {
  id: string;
  company_id: string;
  task_id: string;
  user_id: string;
  kind: 'count' | 'void' | 'damaged';
  location_id: string | null;
  item_id: string | null;
  barcode: string | null;
  quantity: string | null;
  unit_id: string | null;
  base_quantity: string | null;
  voids_id: string | null;
  // صورة التلف: إلزامية لسجل damaged وحده. The damage photo: mandatory for a damaged record only.
  photo_file_id: string | null;
  note: string | null;
  round: Generated<number>;
  scanned_at: Date;
  received_at: DefaultedTimestamp;
}

export interface AuditTaskBalancesTable {
  task_id: string;
  item_id: string;
  company_id: string;
  quantity: string;
}

export interface AuditTaskAssigneesTable {
  task_id: string;
  user_id: string;
  company_id: string;
  created_at: DefaultedTimestamp;
  created_by: string | null;
}

export interface UserWarehousesTable {
  user_id: string;
  warehouse_id: string;
  company_id: string;
  created_at: DefaultedTimestamp;
  created_by: string | null;
}

export interface ItemsTable extends AuditColumns {
  id: string;
  company_id: string;
  barcode: string;
  sku: string | null;
  name: string;
  search_text: string;
  /** numeric يعود نصاً من pg (لا number). numeric comes back from pg as a string (never number). */
  price: string | null;
  supplier: string | null;
  category: string | null;
  account_no: string | null;
  base_unit: Generated<string>;
  tolerance_pct: string | null;
  active: Generated<boolean>;
  source: Generated<'manual' | 'import' | 'pos'>;
  import_hidden: Generated<boolean>;
  last_imported_at: Date | null;
}

export interface ItemUnitsTable {
  id: string;
  company_id: string;
  item_id: string;
  name: string;
  factor: string;
  /** باركود التعبئة الاختياري؛ مسحه يختار هذه الوحدة. Optional pack barcode; scanning it selects this unit. */
  barcode: string | null;
  /**
   * المعامل المجمَّد لحظة إرفاق الباركود (يفرضه مشغّل): به تُحسب قراءات ما قبل الربط
   * فلا يحرّكها تغيير المعامل لاحقاً. The factor frozen when the barcode was attached
   * (trigger-enforced): pre-link readings count by it, so a later factor edit cannot move them.
   */
  barcode_factor: ColumnType<string | null, string | null | undefined, string | null>;
  /** قالب الوحدة الذي أُنشئت منه إن وُجد. The unit template it was created from, when any. */
  template_id: ColumnType<string | null, string | null | undefined, string | null>;
  created_at: DefaultedTimestamp;
  created_by: string | null;
}

export interface UnitTemplatesTable extends AuditColumns {
  id: string;
  company_id: string;
  name: string;
  /** numeric يعود نصاً. numeric comes back as a string. */
  default_factor: string;
  description: string | null;
}

export interface PosConnectionsTable {
  company_id: string;
  base_url: string;
  api_key_enc: string;
  api_key_hint: string;
  enabled: Generated<boolean>;
  tenant_name: string | null;
  last_test_at: Date | null;
  last_test_ok: boolean | null;
  last_sync_at: Date | null;
  last_status: string | null;
  version: Generated<number>;
  created_at: DefaultedTimestamp;
  updated_at: DefaultedTimestamp;
  created_by: string | null;
  updated_by: string | null;
}

export interface PosEntityLinksTable {
  id: string;
  company_id: string;
  entity_type: 'warehouse' | 'unit' | 'category' | 'supplier' | 'item';
  external_id: string;
  external_code: string | null;
  local_id: string | null;
  local_name: string | null;
  content_hash: string;
  last_synced_at: DefaultedTimestamp;
  created_at: DefaultedTimestamp;
  updated_at: DefaultedTimestamp;
}

export interface PosSyncRunsTable {
  id: string;
  company_id: string;
  kind: PosSyncRunView['kind'];
  status: 'ok' | 'failed';
  counts: ColumnType<unknown, string | null, string | null>;
  error: string | null;
  started_at: DefaultedTimestamp;
  finished_at: Date | null;
  created_by: string | null;
}

export interface PosCountSendsTable {
  task_id: string;
  company_id: string;
  session_id: string;
  status: Generated<'pending' | 'open' | 'closed' | 'cancelled'>;
  document_number: string | null;
  items: Generated<number>;
  skipped: ColumnType<string[], string | undefined, string>;
  sent_at: Date | null;
  sent_by: string | null;
  created_at: DefaultedTimestamp;
  updated_at: DefaultedTimestamp;
}

export interface PlatformAdminsTable {
  id: string;
  username: string;
  display_name: string;
  password_hash: string;
  must_change_password: Generated<boolean>;
  active: Generated<boolean>;
  token_version: Generated<number>;
  failed_login_count: Generated<number>;
  locked_until: Date | null;
  totp_secret_enc: string | null;
  totp_enrolled_at: Date | null;
  totp_last_step: string | null;
  last_login_at: Date | null;
  created_at: DefaultedTimestamp;
  updated_at: DefaultedTimestamp;
}

export interface Database {
  companies: CompaniesTable;
  users: UsersTable;
  sessions: SessionsTable;
  refresh_tokens: RefreshTokensTable;
  roles: RolesTable;
  role_permissions: RolePermissionsTable;
  user_roles: UserRolesTable;
  warehouses: WarehousesTable;
  variance_reasons: VarianceReasonsTable;
  audit_task_variance_approvals: AuditTaskVarianceApprovalsTable;
  variance_settings: VarianceSettingsTable;
  locations: LocationsTable;
  user_warehouses: UserWarehousesTable;
  items: ItemsTable;
  item_units: ItemUnitsTable;
  audit_task_counters: AuditTaskCountersTable;
  audit_tasks: AuditTasksTable;
  audit_task_assignees: AuditTaskAssigneesTable;
  audit_task_balances: AuditTaskBalancesTable;
  audit_records: AuditRecordsTable;
  audit_log: AuditLogTable;
  audit_task_results: AuditTaskResultsTable;
  audit_recounts: AuditRecountsTable;
  audit_task_unknown: AuditTaskUnknownTable;
  idempotency_keys: IdempotencyKeysTable;
  files: FilesTable;
  pending_items: PendingItemsTable;
  task_scope_locations: TaskScopeLocationsTable;
  task_scope_items: TaskScopeItemsTable;
  item_barcodes: ItemBarcodesTable;
  unit_templates: UnitTemplatesTable;
  pos_connections: PosConnectionsTable;
  pos_entity_links: PosEntityLinksTable;
  pos_sync_runs: PosSyncRunsTable;
  pos_count_sends: PosCountSendsTable;
  platform_admins: PlatformAdminsTable;
}

export type Company = Selectable<CompaniesTable>;
export type NewUser = Insertable<UsersTable>;
export type User = Selectable<UsersTable>;
export type UserUpdate = Updateable<UsersTable>;
