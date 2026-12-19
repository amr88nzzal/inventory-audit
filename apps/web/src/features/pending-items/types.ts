// المواد غير المعرّفة كما يعيدها الخادم. Pending items as the server returns them.
export interface PendingItem {
  id: string;
  barcode: string;
  name: string;
  price: string | null;
  note: string | null;
  productPhotoId: string | null;
  barcodePhotoId: string | null;
  status: 'pending' | 'approved' | 'rejected';
  itemId: string | null;
  // سياق العدّ (المرحلة 5). Count context (phase 5).
  quantity: string | null;
  unitName: string | null;
  taskId: string | null;
  taskNo: number | null;
  taskTitle: string | null;
  locationId: string | null;
  locationCode: string | null;
  locationName: string | null;
  supplier: string | null;
  category: string | null;
  accountNo: string | null;
  reviewNote: string | null;
  reviewedAt: string | null;
  version: number;
  createdAt: string;
  createdByName: string;
}

export interface PendingSearch {
  page: number;
  status: 'pending' | 'approved' | 'rejected' | 'all';
}

// الافتراضي «بانتظار القرار»؛ «الكل» قيمة صريحة في الرابط. Default is "awaiting a decision"; "all" is explicit in the URL.
export const parsePendingSearch = (raw: Record<string, unknown>): PendingSearch => {
  const page = Number(raw['page']);
  const st = raw['status'];
  return {
    page: Number.isInteger(page) && page >= 1 ? page : 1,
    status: st === 'approved' || st === 'rejected' || st === 'all' ? st : 'pending',
  };
};

export const PENDING_ERRORS = {
  ALREADY_REVIEWED: 'pending.alreadyReviewed',
  VERSION_CONFLICT: 'pending.versionConflict',
  BARCODE_TAKEN: 'pending.barcodeTaken',
  NOT_FOUND: 'pending.notFound',
  PENDING_EXISTS: 'pending.pendingExists',
  ITEM_EXISTS: 'pending.itemExists',
  INVALID_PHOTO: 'pending.invalidPhoto',
  INVALID_LOCATION: 'pending.invalidLocation',
  PAYLOAD_TOO_LARGE: 'pending.photoTooBig',
  FORBIDDEN: 'common.forbidden',
};
