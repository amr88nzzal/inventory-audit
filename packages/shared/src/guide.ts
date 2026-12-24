import { normalizeSearch, searchTerms } from './search';

// محتوى شاشة الشروحات خطوة بخطوة: مصدر واحد للويب والموبايل، بالعربية والإنجليزية.
// Step-by-step guide content: one source for web and mobile, in Arabic and English.
export type GuideRole = 'manager' | 'employee';
export interface GuideText {
  ar: string;
  en: string;
}
export interface GuideStep {
  id: string;
  icon: string;
  title: GuideText;
  body: GuideText;
  tip?: GuideText;
  /** مسار الشاشة الفعلية في الويب إن وجد. The real web screen path, when one exists. */
  to?: string;
  action?: GuideText;
}
export interface GuideFaq {
  id: string;
  question: GuideText;
  answer: GuideText;
}

const step = (
  id: string,
  icon: string,
  title: GuideText,
  body: GuideText,
  extra: Partial<GuideStep> = {},
): GuideStep => ({ id, icon, title, body, ...extra });

export const GUIDE_STEPS: Record<GuideRole, readonly GuideStep[]> = {
  manager: [
    step(
      'm-company-users',
      'users',
      { ar: 'الشركة والمستخدمون والصلاحيات', en: 'Company, users and permissions' },
      {
        ar: 'سجّل الدخول برمز الشركة واسم المستخدم وكلمة المرور. من «المستخدمون» أنشئ حسابًا لكل موظف، ومن «الأدوار» امنح كل دور صلاحياته الدقيقة: العدّاد يمسح فقط، والمشرف يرى الأرصدة والفروقات ويغلق ويصدّر. كل شاشة لا تظهر إلا لمن يملك صلاحيتها.',
        en: 'Sign in with the company code, username and password. Create an account per employee under Users, and grant each role its exact permissions under Roles: a counter only scans, while a supervisor sees balances and variances, closes and exports. Each screen appears only with its permission.',
      },
      {
        to: '/users',
        action: { ar: 'افتح المستخدمين', en: 'Open users' },
        tip: {
          ar: 'كلمة المرور المؤقتة تُغيَّر إجباريًا عند أول دخول.',
          en: 'A temporary password must be changed at first sign-in.',
        },
      },
    ),
    step(
      'm-warehouses',
      'warehouse',
      { ar: 'المستودعات والمواقع', en: 'Warehouses and locations' },
      {
        ar: 'أنشئ المستودع ومواقعه كما هي في الواقع (مثل «ديلي» وA-01 وB-01). رمز المستودع ثابت بعد الإنشاء، والمواقع تُستخدم لحصر مهمة الجرد وتسجيل مكان كل قراءة.',
        en: 'Create the warehouse and its locations as they are in reality (for example "Deli", A-01, B-01). The warehouse code is fixed after creation, and locations scope a count task and record where each reading happened.',
      },
      { to: '/warehouses', action: { ar: 'افتح المستودعات', en: 'Open warehouses' } },
    ),
    step(
      'm-items-import',
      'box',
      { ar: 'الأصناف واستيرادها', en: 'Items and importing them' },
      {
        ar: 'كل صنف بباركود أساسي ووحدة أساسية، وباركودات بديلة مفصولة بـ | في خلية واحدة (مسحها ×1)، ووحدات تعبئة حتى عشر لكل منها معامل وباركود خاص (كرتونة ×12 وصندوق ×24)، وتُربط بقالب وحدة الشركة عند تطابق الاسم. فضاء باركود واحد للشركة فلا يتكرر باركود بين صنف وبديل ووحدة تعبئة، داخل الملف أو مع القائم. نزّل نموذج استيراد الأصناف CSV أو Excel من صفحة الاستيراد وعدّل أمثلته، والمعاينة تعرض ملخص الفروق والأخطاء بأرقام الأسطر قبل الاعتماد. الخلية الفارغة والوحدة أو البديل غير المذكور في الملف يبقى كما هو ولا يُحذف. خيار «إخفاء الغائبة عن الملف» يخفي ما جاء من استيراد سابق فقط، والمضافة يدويًا لا تُخفى أبدًا.',
        en: 'Each item has a main barcode and base unit, alternative barcodes separated by | in one cell (each scans as ×1), and up to ten pack units with their own factor and barcode (carton ×12, box ×24), linked to a company unit template when the name matches. One barcode namespace per company, so no barcode repeats across items, aliases and pack units, in the file or against existing data. Download the items import template (CSV or Excel) from the import page and edit its examples; the preview shows a diff summary and line-numbered errors before applying. Blank cells and units or aliases not mentioned in the file stay as they are and are never deleted. "Hide items absent from this file" hides only previously imported items; manually added ones are never hidden.',
      },
      {
        to: '/items',
        action: { ar: 'افتح الأصناف', en: 'Open items' },
        tip: {
          ar: 'الأخطاء تظهر بأرقام أسطر الملف قبل أي كتابة.',
          en: 'Errors are shown with file line numbers before anything is written.',
        },
      },
    ),
    step(
      'm-units',
      'units',
      { ar: 'الوحدات وباركودات الصنف', en: 'Units and item barcodes' },
      {
        ar: 'من شاشة «الوحدات» أنشئ قوالب على مستوى الشركة (كرتونة ×12، صندوق ×24، طبلية ×960) وطبّقها على الأصناف؛ وفي بطاقة الصنف ونافذة تعديله خانة الوحدة قائمة منسدلة بوحدات الشركة تعرض الاسم والمعامل، و«وحدة جديدة…» تنشئ وحدة من نفس المكان. معامل وحدة الصنف يبقى قابلاً للتعديل لكل صنف. باركود الصندوق يُسجَّل من بطاقة الصنف في قسم «باركودات الصنف» الذي يجمع الأساسي وبدائله (×1) وباركود كل وحدة تعبئة بوحدته ومعامله، أو عند تطبيق القالب. مسح باركود الصندوق يضيف معامله من الوحدة الأساسية تلقائياً.',
        en: 'On the Units screen create company templates (carton ×12, box ×24, pallet ×960) and apply them to items; in the item card and its edit dialog the unit field is a dropdown of the company units showing name and factor, and "New unit…" creates one in place. Each item unit factor stays editable per item. Register the box barcode from the item card under "Item barcodes", which groups the primary and alternatives (×1) with every pack unit barcode, unit and factor, or while applying a template. Scanning the box barcode adds its factor in base units automatically.',
      },
      { to: '/units', action: { ar: 'افتح الوحدات', en: 'Open units' } },
    ),
    step(
      'm-pos-sync',
      'import',
      { ar: 'ربط نقطة البيع (Orcastra)', en: 'Point of sale link (Orcastra)' },
      {
        ar: 'من «نقطة البيع» احفظ رابط نقطة البيع ومفتاح API؛ يُحفظ المفتاح مشفراً ولا يظهر بعد الحفظ. اختبر الاتصال، ثم «معاينة الفروقات» تعرض الجديد والمعدّل والمتعارض بالباركود قبل أي كتابة، و«تطبيق المزامنة» يستورد المستودعات والوحدات والفئات والموردين والأصناف بباركوداتها الأساسية والبديلة ووحدات تعبئتها. إعادة المزامنة تحدّث المرتبط بمعرّفه الخارجي ولا تضاعف ولا تحذف بيانات محلية، والمتعارض يُتخطى ويُبلَّغ وحده. أرصدة مستودع تُجلب كلقطة لمهمة مسودة من نفس الشاشة ثم تُراجع قبل بدء العدّ. وبعد إغلاق المهمة يرسل زر «إرسال إلى نقطة البيع» في النتائج ما عُدّ ليُراجع هناك.',
        en: 'Under Point of sale, save the POS address and an API key; the key is stored encrypted and never shown after saving. Test the connection, then Preview differences shows new, updated and barcode-conflicting rows before any write, and Apply sync imports warehouses, units, categories, suppliers and items with their primary and alternative barcodes and pack units. Re-syncing updates linked records by external id, never duplicates and never deletes local data; a conflict is skipped and reported alone. Warehouse balances are fetched as a snapshot for a draft task from the same screen and reviewed before counting starts. Once the task is closed, Send to the POS on the results screen sends what was counted for review there.',
      },
      {
        to: '/pos-sync',
        action: { ar: 'افتح نقطة البيع', en: 'Open point of sale' },
        tip: {
          ar: 'الجرد لا يغيّر رصيداً في نقطة البيع: ما يرسله يُراجع هناك ويعتمده مديرها.',
          en: 'The count never changes POS stock: what it sends is reviewed and approved there.',
        },
      },
    ),
    step(
      'm-create-task',
      'tasks',
      { ar: 'إنشاء مهمة الجرد ونطاقها', en: 'Create the count task and its scope' },
      {
        ar: 'من «مهام الجرد ← مهمة جديدة»: العنوان والمستودع والعدّادون المسندون، وفعّل الجرد الأعمى عادة حتى لا يرى العدّاد الرصيد ولا الفرق. حدّد النطاق عند الحاجة بمواقع و/أو أصناف بفئة أو مورد أو قائمة صريحة؛ الفارغ يعني بلا حصر، والنطاق يُضبط في المسودة فقط ويُفرض بالخادم.',
        en: 'Under Count tasks → New task: title, warehouse and assigned counters, with blind counting usually on so counters never see balances or variances. Scope it when needed by locations and/or items by category, supplier or explicit list; empty means unrestricted, scope is set on the draft only and enforced by the server.',
      },
      { to: '/tasks', action: { ar: 'افتح مهام الجرد', en: 'Open count tasks' } },
    ),
    step(
      'm-cycle-file',
      'download',
      { ar: 'استيراد ملف الدورة وربط الأرصدة', en: 'Import the cycle file and bind balances' },
      {
        ar: 'على مسودة المهمة استورد ملف الدورة من المحاسبة (CSV/Excel بنفس الأعمدة): يحدّث الأصناف ويربط لقطة الرصيد النظري بالمهمة في عملية واحدة. رصيد فارغ خطأ صف، وصفر حقيقي يُربط كصفر. هكذا لا يحدث فشل «الأرصدة موجودة لكن غير مربوطة»، ولا يظهر «مطابق» أبدًا بلا رصيد مربوط.',
        en: 'On the draft task, import the accounting cycle file (CSV/Excel, same columns): it updates items and binds the theoretical-balance snapshot to the task in one operation. An empty balance is a row error; a true zero binds as zero. This prevents "balances exist but were not linked", and "matched" never shows without a linked balance.',
      },
      {
        tip: {
          ar: 'بعد بدء المهمة اللقطة مجمّدة؛ تعديل الأصناف لاحقًا لا يغيّر رصيدها.',
          en: 'Once the task starts the snapshot is frozen; later item edits do not change its balances.',
        },
      },
    ),
    step(
      'm-start-follow',
      'play',
      { ar: 'بدء المهمة ومتابعة التقدم', en: 'Start the task and follow progress' },
      {
        ar: 'ابدأ المهمة فيعدّ المسندون بالمسح. تابع من الرئيسية وصفحة المهمة: شريط تقدم، وعدد المواد المجهولة بانتظار قرارك، وتنبيه المسودات التي حان بدؤها. شارة التصدير تخبرك إن صُدّرت المهمة أو تغيّرت منذ آخر تصدير.',
        en: 'Start the task and assignees count by scanning. Follow from Home and the task page: a progress bar, unknown items awaiting your decision, and drafts due to start. The export badge tells you whether the task was exported or changed since the last export.',
      },
      { to: '/', action: { ar: 'افتح الرئيسية', en: 'Open home' } },
    ),
    step(
      'm-pending',
      'pending',
      { ar: 'مراجعة المواد غير المعرّفة', en: 'Review unknown items' },
      {
        ar: 'الباركود المجهول أثناء العدّ يُلتقط بسياقه الكامل: الكمية والمهمة والموقع والعدّاد والوقت. من «المواد غير المعرّفة» اعتمده صنفًا جديدًا أو اربطه بصنف قائم بديلًا أو وحدة تعبئة بمعامل، فيُحتسب مرة واحدة بمصدر موثق بلا مضاعفة. المهمة لا تُغلق ومجهول بلا قرار.',
        en: 'An unknown barcode during counting is captured with full context: quantity, task, location, counter and time. Under Unknown items, approve it as a new item or link it to an existing item as an alias or pack unit with a factor; it counts exactly once with a documented source. A task cannot close with an undecided unknown.',
      },
      { to: '/pending-items', action: { ar: 'افتح المواد غير المعرّفة', en: 'Open unknown items' } },
    ),
    step(
      'm-results',
      'chart',
      { ar: 'النتائج والفروقات وإعادة العدّ', en: 'Results, variances and recounts' },
      {
        ar: 'صفحة النتائج للمشرف فقط: شرائح الكل والمطابقة والزيادة والنقص والمعلَّمة بأعدادها تفلتر بنقرة. الفروقات الكبيرة اطلب لها إعادة عدّ بمراجع ثانٍ لا يرى نتيجة العدّ الأول، واعتمد الفروقات ضمن نسبة تفاوت مضبوطة. التالف عمود مستقل خارج المعدّود دائمًا.',
        en: 'The results page is supervisor-only: All, Matched, Surplus, Shortage and Flagged chips with counts filter in one tap. Request a recount by a second reviewer who cannot see the first result for large variances, and approve variances within a configured tolerance. Damaged stock is always its own column, outside the counted quantity.',
      },
      {
        tip: {
          ar: 'نظري 100 ومعدّود سليم 90 وتالف 5 يعني فرق −10 لا −5.',
          en: 'Theoretical 100, sound counted 90 and damaged 5 means variance −10, not −5.',
        },
      },
    ),
    step(
      'm-close-export',
      'check',
      { ar: 'الإغلاق والتصدير والمحضر', en: 'Close, export and the signed report' },
      {
        ar: 'قبل الإغلاق بوابات واضحة: مجهول معلّق أو إعادة عدّ مفتوحة أو لقطة غير مربوطة تمنع الإغلاق والتصدير. بعد الإغلاق النتيجة مجمّدة والتعديل المباشر مرفوض؛ التصحيح مهمة موثقة جديدة. صدّر Excel عربيًا: ملخص الفروقات وسجل القراءات وأصناف لم تُجرد، منفصلة أو مجمّعة، ومحضر PDF رسميًا بتاريخ طباعة وتوقيعي أمين المستودع والمحاسب. راقب شارة «تغيّرت منذ التصدير» حتى لا ترسل ملفًا قديمًا للمحاسبة.',
        en: 'Clear gates before closing: an undecided unknown, an open recount or an unlinked snapshot blocks closing and export. After closing the result is frozen and direct edits are refused; correction is a new documented task. Export Arabic Excel: variance summary, readings log and uncounted items, separately or combined, plus an official PDF report with print date and warehouse-keeper and accountant signature lines. Watch the "changed since export" badge so you never send accounting a stale file.',
      },
    ),
    step(
      'm-labels',
      'label',
      { ar: 'طباعة ملصقات الباركود', en: 'Print barcode labels' },
      {
        ar: 'من الأصناف اختر ما تريد واطبع ملصقات Code128 بمقاسات 50×30 أو 70×40 أو A4 ونسخ 1–20. وحدة التعبئة لها ملصقها الخاص «صندوق ×24» فيضيف مسحه 24 لا 1.',
        en: 'Select items and print Code128 labels at 50×30, 70×40 or A4, 1–20 copies. A pack unit has its own "box ×24" label, so scanning it adds 24, not 1.',
      },
      { to: '/items', action: { ar: 'افتح الأصناف', en: 'Open items' } },
    ),
  ],
  employee: [
    step(
      'e-sign-in',
      'home',
      { ar: 'تسجيل الدخول', en: 'Sign in' },
      {
        ar: 'افتح النظام وأدخل رمز الشركة واسم المستخدم وكلمة المرور ثم «دخول». رمز الشركة يُتذكَّر في المتصفح، وكلمة المرور المؤقتة تُغيَّر عند أول دخول. على الهاتف التنقّل من الشريط السفلي العائم.',
        en: 'Open the system and enter the company code, username and password, then Sign in. The company code is remembered in the browser, and a temporary password is changed at first sign-in. On a phone, navigation is the floating bottom bar.',
      },
    ),
    step(
      'e-open-task',
      'tasks',
      { ar: 'فتح مهمتك', en: 'Open your task' },
      {
        ar: 'من «مهام الجرد» افتح المهمة المسندة إليك ثم «متابعة العدّ». اختر موقع العدّ إن طلبته المهمة؛ كل مسح بعدها يُسجَّل على هذا الموقع، وخارج نطاق المواقع يُرفض المسح صراحة.',
        en: 'Under Count tasks open the task assigned to you, then Continue counting. Pick the counting location if the task asks for one; every scan after that is recorded at that location, and out-of-scope scans are refused explicitly.',
      },
      { to: '/tasks', action: { ar: 'افتح مهام الجرد', en: 'Open count tasks' } },
    ),
    step(
      'e-count-screen',
      'scan',
      { ar: 'شاشة العدّ الميدانية', en: 'The field counting screen' },
      {
        ar: 'كاميرا مسح مضمّنة أعلى الشاشة بخط مسح وفلاش عند دعم الجهاز، وحقل باركود كبير «جاهز للمسح» والتركيز فيه دائمًا على الكمبيوتر. تحتها ملخص سريع بالأسطر والمجموع والتالف، وشرائح تصفية لقائمة إدخالاتك، وزر «تالف» عائم. الكاميرا قابلة للطي ولا تسرق تركيز القارئ.',
        en: 'An embedded scan camera at the top with a scan line and flash where the device supports it, and a large "ready to scan" barcode field that always keeps focus on desktop. Below: a quick summary of lines, total and damaged, filter chips for your entries, and a floating Damaged button. The camera collapses and never steals reader focus.',
      },
    ),
    step(
      'e-modes',
      'play',
      { ar: 'أنماط العدّ الثلاثة', en: 'The three counting modes' },
      {
        ar: '«سريع» يسجّل فورًا بالكمية الظاهرة. «بتأكيد الكمية» يعرض بطاقة الصنف لتأكيد الكمية قبل الحفظ. «+1» يقفل الكمية على 1 فكل مسحة تضيف وحدة، ومسحة صندوق ×24 تضيف 24. اختر ما يناسب سرعتك ودقة المهمة.',
        en: 'Fast records immediately with the shown quantity. Confirm quantity shows the item card to confirm before saving. +1 locks quantity to 1 so each scan adds one unit, and a box ×24 scan adds 24. Pick what fits your speed and the task accuracy.',
      },
    ),
    step(
      'e-scan-pack-expr',
      'barcode',
      { ar: 'المسح والتعبئة والتعبيرات', en: 'Scanning, pack units and expressions' },
      {
        ar: 'القارئ يكتب الباركود ثم Enter كلوحة مفاتيح؛ القراءة تُسجَّل والحقل يفرغ والتركيز يعود فورًا فتمسح متتاليًا دون فأرة. مسح باركود الصندوق يختار وحدة التعبئة تلقائيًا بشارة «صندوق ×24»: صندوقان + 3 قطع = 51. الكمية تقبل تعبيرًا مثل 6*24 أو ٦*٢٤ فيعطي 144 مع معاينة، والخاطئ يُرفض برسالة واضحة. اختصارات: Esc لمسح الإدخال وF2 للكمية وCtrl+Z للتراجع.',
        en: 'The reader types the barcode then Enter like a keyboard; the reading records, the field clears and focus returns instantly for consecutive scans without a mouse. Scanning a box barcode auto-selects the pack unit with a "box ×24" badge: two boxes + 3 singles = 51. Quantity accepts an expression like 6*24 giving 144 with a preview; an invalid one is refused clearly. Shortcuts: Esc clears input, F2 quantity, Ctrl+Z undo.',
      },
    ),
    step(
      'e-damaged',
      'pending',
      { ar: 'تسجيل التالف بصورة', en: 'Record damaged stock with a photo' },
      {
        ar: 'فعّل زر «تالف» وسجّل الكمية مع صورة للتلف: «التقاط صورة» يفتح الكاميرا مباشرة أو «رفع صورة» من الجهاز، مع معاينة واستبدال. التالف خارج المعدّود السليم دائمًا ويظهر عمودًا مستقلًا، فلا يخفي نقصًا ولا يضخّم عدّك.',
        en: 'Turn on Damaged and record the quantity with a damage photo: Capture photo opens the camera directly or Upload photo picks from the device, with preview and replace. Damaged stock is always outside the sound counted quantity and shows as its own column, so it never hides a shortage or inflates your count.',
      },
    ),
    step(
      'e-unknown',
      'pending',
      { ar: 'صنف مجهول لا يوقفك', en: 'An unknown item does not stop you' },
      {
        ar: 'باركود غير معروف لا يوقف العدّ؛ يُلتقط في «المواد غير المعرّفة» بسياقه (الكمية والمهمة والموقع ووقته) وزر «سجّل كمادة جديدة» يضيف الاسم والصورة. المشرف يحسمه لاحقًا فيُحتسب مرة واحدة. تابع مسحك عاديًا.',
        en: 'An unknown barcode does not stop counting; it is captured under Unknown items with its context (quantity, task, location, time) and "Register as new item" adds name and photo. The supervisor decides later and it counts exactly once. Keep scanning as usual.',
      },
    ),
    step(
      'e-offline',
      'check',
      { ar: 'انقطاع الاتصال والطابور', en: 'Connection drops and the queue' },
      {
        ar: 'كل قراءة تُحفظ أولًا في طابور دائم ثم تُرسل. إن انقطع الاتصال تابع المسح: لوحة الطابور تعرض غير المرسلة والفاشلة وزر «إرسال الآن»، وعند عودة الاتصال تُرسل تلقائيًا بالمعرّف نفسه فلا تُحسب مرتين ولا تضيع حتى بعد تحديث الصفحة. الرفض النهائي يُركَن «فاشلة» بسبب واضح.',
        en: 'Every reading is saved to a durable queue first, then sent. If the connection drops keep scanning: the queue panel shows unsent and failed with a Send now button, and on reconnect readings send automatically with the same ID, never double-counted or lost, even after a page reload. A final rejection is parked as failed with a clear reason.',
      },
    ),
    step(
      'e-edit-line',
      'pencil',
      { ar: 'تعديل سطر من القائمة', en: 'Edit a line from the list' },
      {
        ar: 'انقر سطرًا في «آخر الإدخالات» فتفتح ورقة سفلية بالصنف والباركود والحالة: عدّل الكمية أو أبطل القراءة بتأكيد أو سجّل المجهول، دون مغادرة شاشة العدّ. الإبطال يبقي الأصل ظاهرًا للمراجع بسجل مقابل، لا حذف صامت.',
        en: 'Tap a line in Latest entries and a bottom sheet opens with the item, barcode and status: edit quantity, void the reading with confirmation, or register the unknown, without leaving the counting screen. Voiding keeps the original visible to the reviewer with a counter-record, never a silent delete.',
      },
    ),
    step(
      'e-simplify-blind',
      'eyeOff',
      { ar: 'تبسيط الشاشة والجرد الأعمى', en: 'Simplify the screen, and blind counting' },
      {
        ar: 'مفاتيح التبسيط محفوظة على جهازك: إخفاء التالف كليًا، إخفاء كاميرا المسح، وصوت واهتزاز منفصلان يؤكدان كل قراءة. وفي الجرد الأعمى لا ترى الرصيد النظري ولا الفرق ولا الدفتري في أي شاشة؛ هذا مقصود حتى تعدّ ما تراه فعلًا لا ما تتوقعه، والمشرف يراجع الفروقات بعدك.',
        en: 'Simplification toggles are saved on your device: hide damaged entirely, hide the scan camera, and separate sound and vibration confirming each reading. In blind counting you never see the theoretical balance, variance or book quantity on any screen; that is deliberate so you count what you actually see, and the supervisor reviews variances after you.',
      },
    ),
  ],
};

export const GUIDE_FAQ: readonly GuideFaq[] = [
  {
    id: 'faq-connection',
    question: {
      ar: 'ظهرت رسالة «لا اتصال لعرض بطاقة الصنف»، ماذا أفعل؟',
      en: 'I see "no connection to show the item card", what do I do?',
    },
    answer: {
      ar: 'تابع المسح؛ قراءاتك محفوظة في الطابور وتُرسل عند عودة الاتصال دون مضاعفة. بطاقة التأكيد تُعاد تلقائيًا عند عودة الشبكة، أو بدّل مؤقتًا للوضع السريع. خطأ الخادم يظهر الآن برسالة مختلفة دقيقة لا كأنه انقطاع.',
      en: 'Keep scanning; your readings are queued and send on reconnect without duplication. The confirm card retries automatically when the network returns, or switch temporarily to Fast mode. A server error now shows its own precise message, not as a connection drop.',
    },
  },
  {
    id: 'faq-gs1',
    question: {
      ar: 'باركودي يبدأ بـ ]C1 ولا يُعرَف، لماذا؟',
      en: 'My barcode starts with ]C1 and is not recognised, why?',
    },
    answer: {
      ar: '‏]C1 بادئة قارئات GS1-128 وليست جزءًا من الرقم المخزّن. النظام يجرّد بادئات القارئات تلقائيًا في كل مسارات المسح فيظهر الرمز النظيف في الحقل والبطاقة. إن بقي مجهولًا فالصنف نفسه غير مسجّل بعد ويُلتقط في المواد غير المعرّفة.',
      en: ']C1 is a GS1-128 reader prefix, not part of the stored number. The system strips reader prefixes automatically in every scan path, showing the clean code in the field and card. If it stays unknown, the item itself is not registered yet and is captured under Unknown items.',
    },
  },
  {
    id: 'faq-unknown',
    question: {
      ar: 'مسحت صنفًا غير معروف، هل ضاع عدّي؟',
      en: 'I scanned an unknown item, is my count lost?',
    },
    answer: {
      ar: 'لا. يُحفظ بسياقه في المواد غير المعرّفة، والمشرف يعتمده صنفًا جديدًا أو يربطه بصنف قائم فيُحتسب مرة واحدة. أكمل العدّ ولا تعيد مسحه مرارًا.',
      en: 'No. It is saved with context under Unknown items, and the supervisor approves it as a new item or links it to an existing one so it counts exactly once. Continue counting and do not rescan it repeatedly.',
    },
  },
  {
    id: 'faq-changed-export',
    question: {
      ar: 'ماذا تعني شارة «تغيّرت منذ التصدير»؟',
      en: 'What does the "changed since export" badge mean?',
    },
    answer: {
      ar: 'المهمة صُدّرت من قبل ثم تغيّر محتواها (قراءات أو حالة أو اعتمادات) فالملف السابق لم يعد يطابقها. صدّر من جديد قبل إرسال أي ملف للمحاسبة، وستتحدث الشارة بتاريخ التصدير الجديد.',
      en: 'The task was exported before and its content then changed (readings, status or approvals), so the earlier file no longer matches. Export again before sending anything to accounting, and the badge updates with the new export date.',
    },
  },
  {
    id: 'faq-pack',
    question: {
      ar: 'مسحت صندوقًا فأضاف 24، هل هذا خطأ؟',
      en: 'I scanned a box and it added 24, is that wrong?',
    },
    answer: {
      ar: 'لا، هذا باركود وحدة تعبئة بمعامل 24 وشارة «صندوق ×24» تؤكده. صندوقان و3 قطع يساوي 51. باركود الصندوق يُسجَّل من بطاقة الصنف في «باركودات الصنف» أو بتطبيق قالب من شاشة «الوحدات». إن أردت قطعة واحدة امسح باركود القطعة لا الصندوق.',
      en: 'No, that is a pack-unit barcode with factor 24, confirmed by the "box ×24" badge. Two boxes and 3 singles equal 51. The box barcode is registered from the item card under "Item barcodes" or by applying a template on the Units screen. For a single unit scan the single barcode, not the box.',
    },
  },
  {
    id: 'faq-pos',
    question: {
      ar: 'زامنت من نقطة البيع فظهر تعارض باركود، ماذا أفعل؟',
      en: 'I synced from the POS and a barcode conflict appeared, what do I do?',
    },
    answer: {
      ar: 'التعارض يعني أن باركود الصنف القادم مستعمل لصنف محلي آخر غير مربوط به، فتُخطي ذلك الصنف وحده واكتملت بقية المزامنة. صحّح الباركود في نقطة البيع أو في الصنف المحلي ثم أعد المزامنة؛ إعادة المزامنة آمنة ولا تضاعف شيئاً.',
      en: 'A conflict means the incoming item barcode is used by a different local item that is not linked to it, so that item alone was skipped and the rest of the sync completed. Fix the barcode in the POS or on the local item and sync again; re-syncing is safe and duplicates nothing.',
    },
  },
  {
    id: 'faq-blind',
    question: {
      ar: 'لماذا لا أرى الرصيد الدفتري أثناء العدّ؟',
      en: 'Why can I not see the book balance while counting?',
    },
    answer: {
      ar: 'لأن المهمة جرد أعمى: تعدّ ما على الرف فعلًا دون تأثير الرقم المتوقع، والمشرف وحده يرى الفروقات ويراجعها. هذا يحمي دقة الجرد ويحميك من تهمة تعديل العدّ ليوافق الدفتري.',
      en: 'Because the task is a blind count: you count what is actually on the shelf without the expected number influencing you, and only the supervisor sees and reviews variances. This protects count accuracy and protects you from any claim of adjusting counts to match the book.',
    },
  },
];

// بحث الشروحات بنفس تطبيع البحث العربي: كل كلمة شرط، في العنوان والشرح والتنبيه باللغتين.
// Guide search with the same Arabic normalization: every word must match, across title, body and tip in both languages.
export const guideMatches = (query: string, texts: readonly string[]): boolean => {
  const terms = searchTerms(query);
  if (terms.length === 0) return true;
  const haystack = normalizeSearch(texts.join(' '));
  return terms.every((term) => haystack.includes(term));
};

export const filterGuideSteps = (role: GuideRole, query: string): readonly GuideStep[] =>
  GUIDE_STEPS[role].filter((s) =>
    guideMatches(query, [
      s.title.ar,
      s.title.en,
      s.body.ar,
      s.body.en,
      s.tip?.ar ?? '',
      s.tip?.en ?? '',
    ]),
  );

export const filterGuideFaq = (query: string): readonly GuideFaq[] =>
  GUIDE_FAQ.filter((f) =>
    guideMatches(query, [f.question.ar, f.question.en, f.answer.ar, f.answer.en]),
  );
