// تطبيع نص البحث العربي: لا فرق بين أشكال الألف والياء والتاء المربوطة، ولا بين الحركات والتطويل
// والأرقام العربية والغربية، ولا بين حالتي الأحرف اللاتينية. يُطبَّق على المخزَّن وعلى مدخل البحث بالدالة نفسها.
// Arabic search normalization: alef/yaa/taa-marbuta variants, diacritics, tatweel, Arabic-Indic digits
// and Latin case all collapse. The same function is applied to what is stored and to the search input.
const DIACRITICS = /[ً-ٰٟۖ-ۭ]/g;
const TATWEEL = /ـ/g;

// كلمات البحث: كل كلمة (أو مقطع منها) شرط مستقل بالترتيب الحر، فـ«قم رس ابي» تطابق «قميص رسمي ابيض».
// حدّ أعلى للكلمات كي لا يتضخم الاستعلام. Search words: each word (or fragment) is an independent condition in any order,
// so "قم رس ابي" matches "قميص رسمي ابيض". Capped so the query cannot balloon.
export const MAX_SEARCH_WORDS = 8;
export const searchTerms = (text: string): string[] => {
  const terms = [
    ...new Set(
      normalizeSearch(text)
        .split(' ')
        .filter((w) => w !== ''),
    ),
  ].slice(0, MAX_SEARCH_WORDS);
  // بحث من علامات ترقيم فقط لا يطابق شيئًا، لا كل شيء. A punctuation-only search matches nothing, not everything.
  return terms.length === 0 && text.trim() !== '' ? ['\u0000'] : terms;
};

// كلمات خام (بلا تطبيع عربي) للأعمدة غير المطبَّعة كالأسماء والعناوين. Raw words (no Arabic normalization) for non-normalized columns such as names and titles.
export const rawSearchTerms = (text: string): string[] =>
  [
    ...new Set(
      text
        .toLowerCase()
        .split(/\s+/)
        .filter((w) => w !== ''),
    ),
  ].slice(0, MAX_SEARCH_WORDS);

export const normalizeSearch = (text: string): string =>
  text
    .normalize('NFKC')
    .replace(DIACRITICS, '')
    .replace(TATWEEL, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/[ىی]/g, 'ي')
    .replace(/ک/g, 'ك')
    .replace(/گ/g, 'ك')
    .replace(/چ/g, 'ج')
    .replace(/پ/g, 'ب')
    .replace(/ڤ/g, 'ف')
    .replace(/[،؛؟«»"'()[\]{}<>|/\\–—:;,.!?]/g, ' ')
    .replace(/ة/g, 'ه')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

// يُهرَّب % و_ و\ كي لا يصبح مدخل المستخدم نمطاً في LIKE.
// Escape %, _ and \ so user input never becomes a LIKE pattern.
export const escapeLike = (text: string): string => text.replace(/[\\%_]/g, (c) => `\\${c}`);
