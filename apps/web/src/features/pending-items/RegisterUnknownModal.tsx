import { createPendingItemSchema, FILE_MAX_BYTES } from '@inventory/shared';
import type { FilePurpose } from '@inventory/shared';
import {
  Alert,
  Button,
  FileInput,
  Group,
  Modal,
  Stack,
  Text,
  TextInput,
  Textarea,
} from '@mantine/core';
import { useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { api, ApiError } from '../../api/client';
import { errorKey } from '../../api/errors';
import { usePermission } from '../../auth/AuthProvider';
import { PENDING_ERRORS } from './types';

const ACCEPT = 'image/jpeg,image/png,image/webp';

// تسجيل مادة غير معرّفة: رفع الصورتين أولاً ثم إنشاء الطلب بمعرّفيهما. المعرّف المرفوع يُحفظ فلا يُعاد رفعه عند إعادة المحاولة.
// Register an unknown item: upload both photos first, then create the request with their ids. An uploaded id is kept so a retry does not re-upload.
export const RegisterUnknownModal = ({
  barcode,
  taskId,
  locationId,
  quantity,
  onClose,
  onDone,
}: {
  barcode: string;
  // سياق شاشة العدّ إن فُتح منها. Count-screen context when opened from there.
  taskId?: string | undefined;
  locationId?: string | null | undefined;
  quantity?: string | undefined;
  onClose: () => void;
  onDone: () => void;
}) => {
  const { t } = useTranslation();
  const canUpload = usePermission('inventory.file.upload');
  const [form, setForm] = useState({
    name: '',
    price: '',
    note: '',
    quantity: quantity ?? '',
    unitName: '',
    supplier: '',
    category: '',
    accountNo: '',
  });
  const [product, setProduct] = useState<File | null>(null);
  const [barcodePhoto, setBarcodePhoto] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const uploaded = useRef(new Map<File, string>());

  const upload = async (file: File, purpose: FilePurpose): Promise<string> => {
    const known = uploaded.current.get(file);
    if (known) return known;
    if (file.size > FILE_MAX_BYTES) throw new ApiError(413, 'PAYLOAD_TOO_LARGE', 'too large');
    const r = await api.upload<{ id: string }>(`/files?purpose=${purpose}`, file);
    uploaded.current.set(file, r.data.id);
    return r.data.id;
  };

  const submit = async (ev: FormEvent) => {
    ev.preventDefault();
    if (busy) return;
    const price = form.price.trim();
    const note = form.note.trim();
    const parsed = createPendingItemSchema.safeParse({
      barcode,
      name: form.name,
      ...(price ? { price } : {}),
      ...(note ? { note } : {}),
      ...(form.quantity.trim() ? { quantity: form.quantity.trim() } : {}),
      ...(form.unitName.trim() ? { unitName: form.unitName.trim() } : {}),
      ...(taskId ? { taskId } : {}),
      ...(locationId ? { locationId } : {}),
      ...(form.supplier.trim() ? { supplier: form.supplier.trim() } : {}),
      ...(form.category.trim() ? { category: form.category.trim() } : {}),
      ...(form.accountNo.trim() ? { accountNo: form.accountNo.trim() } : {}),
    });
    if (!parsed.success) {
      setError('pending.invalidForm');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const productPhotoId = product ? await upload(product, 'product_photo') : undefined;
      const barcodePhotoId = barcodePhoto ? await upload(barcodePhoto, 'barcode_photo') : undefined;
      await api.post('/pending-items', {
        ...parsed.data,
        ...(productPhotoId ? { productPhotoId } : {}),
        ...(barcodePhotoId ? { barcodePhotoId } : {}),
      });
      onDone();
    } catch (e) {
      setError(e instanceof ApiError ? errorKey(e, PENDING_ERRORS) : 'count.errGeneric');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      opened
      onClose={onClose}
      title={t('pending.registerTitle')}
      closeButtonProps={{ 'aria-label': t('common.closeDialog') }}
    >
      <form onSubmit={(e) => void submit(e)} noValidate>
        <Stack>
          <Text size="sm" c="dimmed">
            {t('pending.registerHint')}
          </Text>
          <TextInput label={t('pending.barcode')} value={barcode} readOnly dir="ltr" />
          <TextInput
            label={t('pending.name')}
            required
            data-autofocus
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.currentTarget.value })}
          />
          <TextInput
            label={t('pending.price')}
            value={form.price}
            inputMode="decimal"
            dir="ltr"
            onChange={(e) => setForm({ ...form, price: e.currentTarget.value })}
          />
          <Group grow>
            <TextInput
              label={t('pending.quantity')}
              value={form.quantity}
              inputMode="decimal"
              dir="ltr"
              onChange={(e) => setForm({ ...form, quantity: e.currentTarget.value })}
            />
            <TextInput
              label={t('pending.unitName')}
              value={form.unitName}
              onChange={(e) => setForm({ ...form, unitName: e.currentTarget.value })}
            />
          </Group>
          <Group grow>
            <TextInput
              label={t('pending.supplier')}
              value={form.supplier}
              onChange={(e) => setForm({ ...form, supplier: e.currentTarget.value })}
            />
            <TextInput
              label={t('pending.category')}
              value={form.category}
              onChange={(e) => setForm({ ...form, category: e.currentTarget.value })}
            />
            <TextInput
              label={t('pending.accountNo')}
              value={form.accountNo}
              onChange={(e) => setForm({ ...form, accountNo: e.currentTarget.value })}
            />
          </Group>
          <Textarea
            label={t('pending.note')}
            value={form.note}
            onChange={(e) => setForm({ ...form, note: e.currentTarget.value })}
          />
          {canUpload ? (
            <>
              <FileInput
                label={t('pending.photoProduct')}
                accept={ACCEPT}
                placeholder={t('pending.choosePhoto')}
                value={product}
                onChange={setProduct}
                clearable
              />
              <FileInput
                label={t('pending.photoBarcode')}
                accept={ACCEPT}
                placeholder={t('pending.choosePhoto')}
                value={barcodePhoto}
                onChange={setBarcodePhoto}
                clearable
              />
            </>
          ) : (
            <Text size="sm" c="dimmed">
              {t('pending.needUpload')}
            </Text>
          )}
          {error && (
            <Alert color="red" role="alert">
              {t(error)}
            </Alert>
          )}
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" loading={busy}>
              {t('pending.submit')}
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
};
