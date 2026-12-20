# بيانات الاستيراد التجريبية

- `demo-cycle-import.csv` مودع في المستودع، بالأعمدة الـ13 العربية نفسها لملف الدورة، وفاصل `;` وBOM لExcel العربي.
- ملف Excel يُولَّد بالأمر التالي ولا يُودع ثنائياً:

```bash
cd apps/api
npx tsx src/cli.ts demo-import-files ../../docs/demo-data
# أو من حزمة API: pnpm demo:import-files ../../docs/demo-data
```

ينتج الأمر `demo-cycle-import.csv` و`demo-cycle-import.xlsx` بنفس الصفوف والأعمدة. جرّبهما على مهمة مسودة في الشركة التجريبية فقط: فيهما مياه بوحدتي تعبئة ×12 و×24 ورصيد 89، وعصير، وصفر حقيقي مكتوب صراحة، وصنف جديد. لا ترفعهما على شركة حقيقية.
