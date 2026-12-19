# تطبيق الموبايل «جرد المستودع» — البناء والتثبيت والنشر

التطبيق موجود في `apps/mobile` (Expo / React Native) ويتصل بخادم الإنتاج
`https://inv.amrodev.com` افتراضيًا. يغطي: الدخول وتغيير كلمة المرور المؤقتة،
اختيار المهمة، العدّ بالكاميرا أو ماسح الجهاز أو الإدخال اليدوي، تسجيل المادة
المجهولة بصورتين، تسجيل التالف بصورة، الطابور والمزامنة دون اتصال، عدّاتي
والإبطال، إعادة العدّ، تقارير المهمة والمشاركة، وشاشة الشروحات خطوة بخطوة.

- الاسم: «جرد المستودع»، الإصدار `1.0.0`.
- معرّف الحزمة (أندرويد وiOS): `com.amrodev.inventory` — لا يتغير أبدًا، وإلا
  ثُبّت التحديث كتطبيق جديد منفصل.
- الأيقونة وشاشة البداية بالهوية الزمردية/الذهبية، وتُولَّد من
  `apps/mobile/scripts/generate-icons.mjs` (`pnpm --filter @inventory/mobile icons`)؛
  بناء EAS يولّدها تلقائيًا قبل التثبيت عبر خطاف `eas-build-pre-install`.
- الإذن الوحيد المطلوب: الكاميرا (مسح الباركود وصورة التالف)، بوصف عربي.
  لا ميكروفون ولا موقع ولا جهات اتصال.
- عنوان الخادم يُضبط وقت البناء بمتغير `EXPO_PUBLIC_API_URL`؛ ملفا البناء في
  `eas.json` يثبّتانه على الإنتاج. لخادم تجريبي: غيّر القيمة في ملف البناء أو
  مرّرها في بيئة الأمر قبل `eas build`.

## ما يحتاجه Amr قبل أول بناء

1. **حساب Expo مجاني** على expo.dev (بريد وكلمة مرور) — البناء السحابي EAS
   يعمل تحت حسابه، ولا يمكن البناء دون حساب.
2. **مفتاح توقيع أندرويد**: يولّده EAS تلقائيًا عند أول بناء ويحفظه في الحساب؛
   لا حاجة لإنشائه يدويًا. احفظ نسخة احتياطية منه من لوحة Expo بعد أول بناء
   (`eas credentials`)، ففقدانه يعني عدم القدرة على تحديث التطبيق المثبّت.
3. للمتجر لاحقًا فقط: حساب Google Play Console (25 دولارًا مرة واحدة) و/أو
   حساب Apple Developer (99 دولارًا سنويًا) لـ TestFlight والمتجر.

## بناء APK من GitHub Actions (الطريق المعتمد — بلا سيرفر محلي)

المشروع مربوط بحساب Expo (`owner: amr.nzzal` و`projectId` مودعان في
`apps/mobile/app.json`)، وملف `.github/workflows/build-apk.yml` يبني الـAPK
يدويًا فقط. ثلاث خطوات مرة واحدة ثم زر:

1. **أنشئ رمز وصول Expo**: سجّل الدخول على expo.dev، ثم من إعدادات حسابك
   (Account settings ← Access tokens) أنشئ رمزًا جديدًا وانسخه. لا ترسله في
   أي محادثة ولا تضعه في الكود.
2. **احفظه سرًا في GitHub**: في مستودع `inventory-audit` افتح
   Settings ← Secrets and variables ← Actions ← New repository secret،
   الاسم `EXPO_TOKEN` والقيمة هي الرمز، ثم Add secret.
3. **ابنِ**: افتح تبويب Actions ← «Build APK» ← Run workflow ← Run workflow.
   البناء يعمل على خوادم Expo ويستغرق بضع دقائق؛ عند انتهائه يظهر رابط
   البناء والتثبيت في ملخص التشغيل (Summary) وفي سجل خطوة البناء.

افتح الرابط على هاتف أندرويد، نزّل الـAPK وثبّته (اسمح بالتثبيت من المتصفح
عند الطلب)، ثم سجّل الدخول برمز الشركة واسم المستخدم وكلمة المرور نفسها في
الويب. ملف `preview` ينتج APK توزيع داخلي قابلًا للتثبيت المباشر، ومفتاح
التوقيع يولّده EAS تلقائيًا عند أول بناء ويحفظه في الحساب — احفظ نسخة
احتياطية منه بعد أول بناء كما في قسم «ما يحتاجه Amr».

### إنشاء ملف الـWorkflow مرة واحدة من واجهة GitHub

صلاحية الموصل لا تشمل ملفات `.github/workflows`، فيُنشأ الملف مرة واحدة يدويًا:
في المستودع افتح Add file ← Create new file، والاسم
`.github/workflows/build-apk.yml`، والصق المحتوى التالي كاملًا ثم Commit.
بعدها يظهر «Build APK» في تبويب Actions.

```yaml
name: Build APK

# بناء APK يدوي فقط من تبويب Actions — لا بناء تلقائي يستهلك حصة EAS.
# Manual-only APK build from the Actions tab — no automatic builds eating the EAS quota.
# يحتاج سر EXPO_TOKEN في إعدادات المستودع (انظر docs/mobile-app-ar.md).
# Requires the EXPO_TOKEN repository secret (see docs/mobile-app-ar.md).
on:
  workflow_dispatch:

permissions:
  contents: read

concurrency:
  group: build-apk
  cancel-in-progress: false

jobs:
  build-apk:
    runs-on: ubuntu-latest
    env:
      EXPO_TOKEN: ${{ secrets.EXPO_TOKEN }}
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: pnpm
      - name: التحقق من سر EXPO_TOKEN
        run: |
          if [ -z "$EXPO_TOKEN" ]; then
            echo "::error::سر EXPO_TOKEN غير موجود. أنشئ رمز وصول من حساب Expo واحفظه في Settings > Secrets and variables > Actions باسم EXPO_TOKEN (انظر docs/mobile-app-ar.md)."
            exit 1
          fi
      - run: pnpm install --frozen-lockfile
      # ملف preview في eas.json ينتج APK توزيع داخلي قابلًا للتثبيت المباشر،
      # وخطاف eas-build-pre-install يولّد الأيقونات على خوادم EAS قبل التثبيت.
      # The preview profile in eas.json yields a directly installable internal APK;
      # the eas-build-pre-install hook generates the icons on EAS before install.
      - name: بناء APK على EAS (preview / android)
        working-directory: apps/mobile
        run: |
          set -o pipefail
          npx eas-cli@latest build --profile preview --platform android --non-interactive 2>&1 | tee "$RUNNER_TEMP/eas-build.log"
      - name: رابط التثبيت في ملخص التشغيل
        if: always()
        run: |
          link=$(grep -oE 'https://expo\.dev/[^[:space:]]+' "$RUNNER_TEMP/eas-build.log" | tail -1 || true)
          {
            echo '## بناء APK — جرد المستودع'
            echo ''
            if [ -n "$link" ]; then
              echo "رابط البناء والتثبيت: $link"
              echo ''
              echo 'افتح الرابط على هاتف أندرويد، نزّل الـAPK وثبّته (اسمح بالتثبيت من المتصفح عند الطلب)، ثم سجّل الدخول برمز الشركة واسم المستخدم وكلمة المرور نفسها في الويب.'
            else
              echo 'لم يُعثر على رابط بناء في السجل — راجع خطوة البناء أعلاه لمعرفة الخطأ.'
            fi
          } >> "$GITHUB_STEP_SUMMARY"
```

## بناء APK بالأوامر المحلية (بديل)

```bash
pnpm install
npm install -g eas-cli        # أو استخدم npx eas-cli في كل أمر
cd apps/mobile
eas login                     # حساب Expo
eas init                      # مرة واحدة: يربط المشروع بالحساب ويكتب projectId في app.json
eas build --profile preview --platform android
```

- ملف `preview` يبني APK قابلًا للتثبيت المباشر (توزيع داخلي).
- عند انتهاء البناء يعطي EAS رابط تنزيل ورمز QR: افتحه على الهاتف، نزّل
  الـAPK، واسمح بالتثبيت من المتصفح عند الطلب («تثبيت تطبيقات غير معروفة»).
- سجّل الدخول برمز الشركة واسم المستخدم وكلمة المرور نفسها في الويب.
  حقول الدخول فارغة عمدًا؛ لا بيانات تجريبية مضمّنة في التطبيق.

## بناء نسخة المتجر (AAB) والنشر

```bash
cd apps/mobile
eas build --profile production --platform android   # AAB لمتجر Google Play
eas submit --platform android                       # بعد ربط حساب Play Console
```

- ملف `production` يبني حزمة AAB ويرفع رقم الإصدار الداخلي تلقائيًا
  (`autoIncrement` مع `appVersionSource: remote`).
- أول رفع لمتجر Play يتم يدويًا من وحدة التحكم عادة، ثم يعمل `eas submit`.

## iOS (TestFlight ثم المتجر)

```bash
cd apps/mobile
eas build --profile production --platform ios
eas submit --platform ios
```

- يحتاج حساب Apple Developer مدفوعًا؛ EAS يولّد الشهادات وملفات التهيئة
  تلقائيًا بعد تسجيل الدخول بحساب Apple أثناء البناء.
- للتجربة الداخلية دون متجر: ملف `preview` مع
  `eas build --profile preview --platform ios` يبني نسخة توزيع داخلي، لكن
  تثبيتها على iPhone يحتاج تسجيل معرّف الجهاز (UDID) في حساب Apple.

## تحديث التطبيق بعد تعديل الكود

- تعديلات JavaScript فقط يمكن دفعها هوائيًا لاحقًا بـ EAS Update إن فُعّلت؛
  حاليًا كل تعديل يحتاج بناءً جديدًا وتثبيتًا فوق القديم (البيانات والطابور
  يبقيان ما دام معرّف الحزمة ومفتاح التوقيع ثابتين).
- ارفع `version` في `app.json` عند إصدار يراه المستخدم (1.0.0 ← 1.1.0).

## التحقق بعد التثبيت على الجهاز

1. الأيقونة والاسم «جرد المستودع» على الشاشة الرئيسية، وشاشة بداية زمردية.
2. الدخول بحساب إنتاجي، وطلب إذن الكاميرا بوصف عربي عند أول مسح.
3. مسح معرّف ومجهول وتالف بصورة، ثم وضع الطيران: العدّ يستمر والطابور يبقى
   بعد إغلاق التطبيق، والمزامنة عند عودة الاتصال بلا مضاعفة.
4. شاشة الشروحات تفتح على دور المستخدم.
