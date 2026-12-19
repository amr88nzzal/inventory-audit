import { describe, expect, it } from 'vitest';
import {
  escapeLike,
  MAX_SEARCH_WORDS,
  normalizeSearch,
  rawSearchTerms,
  searchTerms,
} from './search';

describe('normalizeSearch', () => {
  it('collapses alef, yaa, taa marbuta and hamza forms', () => {
    expect(normalizeSearch('أحمد')).toBe(normalizeSearch('احمد'));
    expect(normalizeSearch('إيمان')).toBe(normalizeSearch('ايمان'));
    expect(normalizeSearch('مستودع الواجهة')).toBe(normalizeSearch('مستودع الواجهه'));
    expect(normalizeSearch('على')).toBe(normalizeSearch('علي'));
    expect(normalizeSearch('مسؤول')).toBe(normalizeSearch('مسوول'));
  });
  it('drops diacritics and tatweel', () => {
    expect(normalizeSearch('مُسْتَوْدَع')).toBe('مستودع');
    expect(normalizeSearch('مســتودع')).toBe('مستودع');
  });
  it('unifies Arabic-Indic and Persian digits with Latin ones, and Latin case', () => {
    expect(normalizeSearch('صالة ٥')).toBe('صاله 5');
    expect(normalizeSearch('صالة ۵')).toBe('صاله 5');
    expect(normalizeSearch('WH-Main')).toBe('wh-main');
  });
  it('collapses whitespace and trims', () => {
    expect(normalizeSearch('  مستودع   رئيسي ')).toBe('مستودع رييسي');
    expect(normalizeSearch('')).toBe('');
  });
  it('unifies Persian letters and drops punctuation separators', () => {
    expect(normalizeSearch('کتاب، چای/پسته')).toBe(normalizeSearch('كتاب جاي بسته'));
    expect(searchTerms('مياه (330) مل')).toEqual(['مياه', '330', 'مل']);
  });
  it('is idempotent', () => {
    const once = normalizeSearch('أَلْمُسْتَوْدَعُ الرَّئِيسِيَّة ١٢');
    expect(normalizeSearch(once)).toBe(once);
  });
});

describe('escapeLike', () => {
  it('escapes the three LIKE metacharacters', () => {
    expect(escapeLike('50%_off\\')).toBe('50\\%\\_off\\\\');
    expect(escapeLike('plain')).toBe('plain');
  });
});

describe('searchTerms', () => {
  it('splits into normalized words in any order, without duplicates or blanks', () => {
    expect(searchTerms('  قم   رس ابي ')).toEqual(['قم', 'رس', 'ابي']);
    expect(searchTerms('أبيض أبيض ابيض')).toEqual(['ابيض']);
    expect(searchTerms('')).toEqual([]);
    expect(searchTerms('   ')).toEqual([]);
  });
  it('normalizes Arabic forms like the stored search text', () => {
    expect(searchTerms('إيمان ٥')).toEqual(['ايمان', '5']);
  });
  it('a punctuation-only search matches nothing, and % stays literal', () => {
    expect(searchTerms('!!!')).toEqual(['\u0000']);
    expect(searchTerms('%')).toEqual(['%']);
    expect(searchTerms('   ')).toEqual([]);
  });
  it('is capped so a huge query cannot balloon', () => {
    expect(searchTerms(Array.from({ length: 30 }, (_, i) => `w${i}`).join(' '))).toHaveLength(
      MAX_SEARCH_WORDS,
    );
  });
});

describe('rawSearchTerms', () => {
  it('keeps the raw spelling (lower-cased) for non-normalized columns', () => {
    expect(rawSearchTerms('Ahmad  أحمد')).toEqual(['ahmad', 'أحمد']);
    expect(rawSearchTerms('a a')).toEqual(['a']);
    expect(rawSearchTerms(Array.from({ length: 30 }, (_, i) => `w${i}`).join(' '))).toHaveLength(
      MAX_SEARCH_WORDS,
    );
  });
});
