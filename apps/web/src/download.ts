// حفظ Blob ملفاً على جهاز المستخدم برابط محلي مؤقت. Save a Blob as a file on the user's device via a temporary local URL.
export const saveBlob = (data: Blob, filename: string): void => {
  const url = URL.createObjectURL(data);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
};
