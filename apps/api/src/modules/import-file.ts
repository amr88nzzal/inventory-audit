import { CsvError, ImportFileError, parseCsv } from '@inventory/shared';
import type { CsvRow } from '@inventory/shared';
import { AppError } from '../errors';
import { readXlsx, XlsxError } from '../xlsx';

// ملف وارد واحد بشكلين: CSV نصي أو Excel (.xlsx) بنفس الأعمدة؛ الكشف من توقيع ZIP لا من الامتداد.
// One inbound file in two shapes: CSV text or Excel (.xlsx) with the same columns; detected by the ZIP signature, not the extension.
export const tableFromUpload = (body: Buffer | string): CsvRow[] => {
  if (typeof body !== 'string' && body.length >= 4 && body[0] === 0x50 && body[1] === 0x4b) {
    try {
      return readXlsx(body);
    } catch (err) {
      if (err instanceof XlsxError)
        throw new AppError('IMPORT_BAD_XLSX', 422, `Not a readable Excel file: ${err.message}`);
      throw err;
    }
  }
  const text = typeof body === 'string' ? body : body.toString('utf8');
  try {
    return parseCsv(text);
  } catch (err) {
    if (err instanceof CsvError) throw new ImportFileError('BAD_CSV', err.message);
    throw err;
  }
};
