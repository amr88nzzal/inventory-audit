import type { Permission } from './permissions';

// الشركة التجريبية: حساباتها وكلمة مرورها معروفة عمداً وتُنشر في الدليل، لذلك لا تحوي إلا بيانات وهمية.
// The demo company: its accounts and password are deliberately public (shown in the guide), so it
// holds fake data only.
export const DEMO_COMPANY_CODE = 'demo';
export const DEMO_COMPANY_NAME = 'شركة النور للتجارة (تجريبية)';
export const DEMO_PASSWORD = 'Demo-Inventory-2026';

export interface DemoAccount {
  username: string;
  displayName: string;
  /** null = دور المدير النظامي. null = the system admin role. */
  role: string | null;
  /** رموز المستودعات المسموحة؛ فارغ = كلها. Allowed warehouse codes; empty = all. */
  warehouses?: readonly string[];
  /** كلمة مرور مؤقتة: تُجبر على التغيير عند أول دخول. A temporary password: forced change at first sign-in. */
  mustChangePassword?: boolean;
}

export interface DemoWarehouse {
  code: string;
  name: string;
  locations: readonly { code: string; name: string }[];
}

// طبقة المرحلة 2: مستودعات ومواقع وهمية. Phase 2 layer: fake warehouses and locations.
export interface DemoItem {
  barcode: string;
  name: string;
  price: string;
  category: string;
  supplier: string;
  sku?: string;
  accountNo?: string;
  baseUnit?: string;
  /** صنف جاء من استيراد سابق ثم غاب عن ملف لاحق فأُخفي تلقائياً. Imported then auto-hidden when absent later. */
  importHidden?: boolean;
  units?: readonly { name: string; factor: string; barcode?: string }[];
}

// طبقة المرحلة 2ب: أصناف وهمية بباركودات تجريبية (ليست لمنتجات حقيقية).
// Phase 2b layer: fake items with made-up barcodes (not real products).
export const DEMO_ITEMS: readonly DemoItem[] = [
  {
    barcode: '9900000000011',
    name: 'عصير برتقال 1 لتر',
    price: '1.250',
    category: 'مشروبات',
    accountNo: 'ACC-DRINK',
    supplier: 'مصنع الواحة',
    units: [{ name: 'كرتونة', factor: '12', barcode: '9910000000012' }],
  },
  {
    barcode: '9900000000028',
    name: 'مياه معدنية 500 مل',
    price: '0.250',
    category: 'مشروبات',
    accountNo: 'ACC-DRINK',
    supplier: 'مصنع الواحة',
    sku: 'DEMO-WATER-500',
    units: [
      { name: 'علبة', factor: '12', barcode: '9910000000128' },
      { name: 'كرتونة', factor: '24', barcode: '9910000000241' },
      { name: 'باليت', factor: '960', barcode: '9910000009605' },
    ],
  },
  {
    barcode: '9900000000035',
    name: 'أرز بسمتي 5 كغ',
    price: '7.900',
    category: 'مواد غذائية',
    accountNo: 'ACC-FOOD',
    supplier: 'شركة الحبوب',
    units: [{ name: 'كرتونة', factor: '4' }],
  },
  {
    barcode: '9900000000042',
    name: 'سكر ناعم 1 كغ',
    price: '0.850',
    category: 'مواد غذائية',
    accountNo: 'ACC-FOOD',
    supplier: 'شركة الحبوب',
    units: [{ name: 'كرتونة', factor: '10' }],
  },
  {
    barcode: '9900000000059',
    name: 'زيت ذرة 1.8 لتر',
    price: '4.500',
    category: 'مواد غذائية',
    accountNo: 'ACC-FOOD',
    supplier: 'شركة النخيل',
    units: [{ name: 'كرتونة', factor: '6' }],
  },
  {
    barcode: '9900000000066',
    name: 'منظف أرضيات 2 لتر',
    price: '2.750',
    category: 'منظفات',
    accountNo: 'ACC-CLEAN',
    supplier: 'شركة الصفاء',
    units: [{ name: 'كرتونة', factor: '8' }],
  },
  {
    barcode: '9900000000073',
    name: 'مناديل ورقية',
    price: '0.600',
    category: 'منظفات',
    accountNo: 'ACC-CLEAN',
    supplier: 'شركة الصفاء',
    units: [{ name: 'صندوق', factor: '40' }],
  },
  {
    barcode: '9900000000080',
    name: 'مفك براغي صغير',
    price: '1.900',
    category: 'أدوات',
    accountNo: 'ACC-TOOLS',
    supplier: 'مؤسسة الأدوات',
  },
  {
    barcode: '9900000000097',
    name: 'مطرقة 500 غرام',
    price: '5.250',
    category: 'أدوات',
    accountNo: 'ACC-TOOLS',
    supplier: 'مؤسسة الأدوات',
  },
  {
    barcode: '9900000000103',
    name: 'بطارية AA (حبة)',
    price: '0.400',
    category: 'أدوات',
    accountNo: 'ACC-TOOLS',
    supplier: 'مؤسسة الأدوات',
    units: [
      { name: 'علبة', factor: '4', barcode: '9910000000043' },
      { name: 'كرتونة', factor: '48', barcode: '9910000000487' },
    ],
  },
  {
    barcode: '9900000000110',
    name: 'جبنة مثلثات (علبة)',
    price: '1.100',
    category: 'مبردات',
    accountNo: 'ACC-COLD',
    supplier: 'شركة الألبان',
    units: [{ name: 'كرتونة', factor: '12' }],
  },
  {
    barcode: '9900000000127',
    name: 'لبن 1 لتر',
    price: '0.950',
    category: 'مبردات',
    accountNo: 'ACC-COLD',
    supplier: 'شركة الألبان',
    units: [{ name: 'كرتونة', factor: '12' }],
  },
  {
    // النظام يشترط باركوداً أساسياً، فهذا صنف بملصق تالف/غير مقروء يُبحث عنه يدوياً برمز المادة.
    // The system requires a primary barcode, so this is the damaged/unreadable-label item found by manual SKU search.
    barcode: 'DEMO-NOLABEL-001',
    sku: 'DEMO-NOLABEL',
    name: 'صنف بملصق تالف (بحث يدوي)',
    price: '3.500',
    category: 'أدوات',
    accountNo: 'ACC-TOOLS',
    supplier: 'مؤسسة الأدوات',
  },
  {
    barcode: '9900000000134',
    sku: 'DEMO-HIDDEN-IMPORT',
    name: 'صنف مخفي من الاستيراد',
    price: '2.000',
    category: 'مشروبات',
    accountNo: 'ACC-DRINK',
    supplier: 'مصنع الواحة',
    importHidden: true,
    units: [{ name: 'كرتونة', factor: '6', barcode: '9910000000067' }],
  },
  {
    barcode: '9900000000141',
    sku: 'DEMO-TRUE-ZERO',
    name: 'صنف رصيده صفر حقيقي',
    price: '1.000',
    category: 'مواد غذائية',
    accountNo: 'ACC-FOOD',
    supplier: 'شركة الحبوب',
  },
];

// قوالب وحدات الشركة التجريبية (شاشة «الوحدات»): قالب واحد لكل اسم وحدة مبذور، بمعامل
// افتراضي قانوني، بينما يبقى معامل كل صنف كما هو في وحدته (كرتونة الزيت ×6 مرتبطة بقالب
// كرتونة الافتراضي ×12). الأسماء هي أسماء وحدات الأصناف المبذورة أعلاه حرفياً، فيعمل
// ربط القالب عند الاستيراد بها أيضاً.
// Demo company unit templates (the Units screen): one template per seeded unit name with a
// canonical default factor, while each item keeps its own factor (the oil carton ×6 links to
// the carton template whose default is ×12). The names match the seeded item units above
// exactly, so import-time template linking works with them too.
export interface DemoUnitTemplate {
  name: string;
  defaultFactor: string;
}

export const DEMO_UNIT_TEMPLATES: readonly DemoUnitTemplate[] = [
  { name: 'علبة', defaultFactor: '12' },
  { name: 'كرتونة', defaultFactor: '12' },
  { name: 'صندوق', defaultFactor: '40' },
  { name: 'باليت', defaultFactor: '960' },
];

export const DEMO_WAREHOUSES: readonly DemoWarehouse[] = [
  {
    code: 'MAIN',
    name: 'المستودع الرئيسي',
    locations: [
      { code: 'A-01', name: 'الواجهة 1' },
      { code: 'A-02', name: 'الواجهة 2' },
      { code: 'B-01', name: 'صالة 1' },
      { code: 'B-02', name: 'صالة 2' },
    ],
  },
  {
    code: 'BR1',
    name: 'مستودع فرع عمّان',
    locations: [
      { code: 'R-01', name: 'رف 1' },
      { code: 'R-02', name: 'رف 2' },
    ],
  },
  { code: 'COLD', name: 'مخزن التبريد', locations: [{ code: 'C-01', name: 'غرفة التبريد' }] },
];

export interface DemoRole {
  name: string;
  description: string;
  permissions: readonly Permission[];
}

export const DEMO_ROLES: readonly DemoRole[] = [
  {
    name: 'مشرف جرد',
    description: 'يتابع الجرد ويطّلع على الأدوار',
    permissions: [
      'identity.role.read',
      'inventory.warehouse.read',
      'inventory.item.read',
      'inventory.task.read',
      'inventory.task.read_all',
      'inventory.task.create',
      'inventory.task.update',
      'inventory.task.start',
      'inventory.task.cancel',
      'inventory.task.balances',
      'inventory.task.close',
      'inventory.task.recount',
      'inventory.task.approve_variance',
      'inventory.file.read',
      'inventory.pending_item.read',
      'inventory.pending_item.review',
    ],
  },
  {
    name: 'موظف جرد',
    description: 'ينفّذ العدّ الميداني',
    permissions: [
      'inventory.warehouse.read',
      'inventory.item.read',
      'inventory.task.read',
      'inventory.task.scan',
      'inventory.file.upload',
      'inventory.file.read',
      'inventory.pending_item.create',
      'inventory.pending_item.read',
    ],
  },
];

// مهمة جرد تجريبية بصيغة مسودة تُسند لموظف المستودع الرئيسي. A demo draft task assigned to the main-warehouse auditor.
export const DEMO_TASK = {
  title: 'جرد المستودع الرئيسي (تجريبي)',
  warehouse: 'MAIN',
  assignee: 'demo.auditor1',
  // لقطة الرصيد النظري التجريبية: أول 5 أصناف بكميات ثابتة. The demo balance snapshot: the first 5 items, fixed quantities.
  balances: ['120', '36', '48', '200', '15.5'],
} as const;

export const DEMO_ACCOUNTS: readonly DemoAccount[] = [
  { username: 'demo.admin', displayName: 'أحمد المدير', role: null },
  { username: 'demo.supervisor', displayName: 'سارة المشرفة', role: 'مشرف جرد' },
  {
    username: 'demo.auditor1',
    displayName: 'خالد موظف الجرد',
    role: 'موظف جرد',
    warehouses: ['MAIN'],
  },
  {
    username: 'demo.auditor2',
    displayName: 'ليلى موظفة الجرد',
    role: 'موظف جرد',
    warehouses: ['BR1'],
  },
  // مراجع ثانٍ لإعادة العدّ في المستودع الرئيسي (لا يصحّ أن يكون من عدّ الصنف). A second reviewer for recounts in the main warehouse (it cannot be whoever counted the item).
  {
    username: 'demo.auditor3',
    displayName: 'عمر مراجع ثانٍ',
    role: 'موظف جرد',
    warehouses: ['MAIN'],
  },
  // موظف جديد بكلمة مؤقتة: لتجربة شاشة تغيير كلمة المرور الإجبارية. A new hire on a temporary password: to try the forced password-change screen.
  {
    username: 'demo.newhire',
    displayName: 'نور موظفة جديدة',
    role: 'موظف جرد',
    warehouses: ['MAIN'],
    mustChangePassword: true,
  },
];

// بيانات سير العمل التجريبية (تُنشأ عبر واجهة API الحقيقية). Demo workflow data (created through the real API).
export const DEMO_WORKFLOW = {
  // باركودات مجهولة تسجّلها الموظفة وتُراجَع بقرارات مختلفة. Unknown barcodes the auditor registers, reviewed with different decisions.
  pending: {
    waiting: { barcode: '7000000000011', name: 'شوكولاتة بالحليب 100 غ', price: '0.900' },
    approve: { barcode: '7000000000028', name: 'عصير تفاح 1 لتر', price: '1.150' },
    reject: { barcode: '7000000000035', name: 'منتج بلا ملصق واضح' },
    link: { barcode: '7000000000042', name: 'عصير برتقال (ملصق جديد)' },
    branch: { barcode: '7000000000059', name: 'حليب طويل الأجل 1 لتر', price: '0.850' },
  },
  // باركود بديل مباشر لصنف قائم. A direct alternative barcode of an existing item.
  alias: '5000000000017',
  // باركود مجهول يُعدّ ولا يُسجَّل أبداً (يظهر في «غير المعرّفة»). An unknown barcode that is counted and never registered (shows in "unknown").
  unknownCounted: '8800000000019',
  scopedUnknown: '8800000000026',
  packExample: { pack24: '9910000000241', pack12: '9910000000128', base: '9900000000028' },
  titles: {
    running: 'جرد قيد التنفيذ (تجريبي)',
    closed: 'جرد مغلق (تجريبي)',
    cancelled: 'جرد ملغى (تجريبي)',
    blind: 'جرد أعمى لفرع عمّان (تجريبي)',
    branchDraft: 'مسودة جرد فرع عمّان (تجريبي)',
    scopedPack: 'جرد نطاق وتعبئة وتالف (تجريبي)',
  },
} as const;
