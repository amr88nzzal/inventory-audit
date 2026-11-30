import { Skeleton, Text } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../api/client';

// صورة محمية: تُجلب بالتوكن وتُعرض برابط محلي يُلغى عند الإزالة (لا تسريب ذاكرة).
// A protected image: fetched with the token and shown through a local URL revoked on unmount (no leak).
export const AuthImage = ({ fileId, alt }: { fileId: string; alt: string }) => {
  const { t } = useTranslation();
  const [url, setUrl] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ['file', fileId],
    queryFn: async () => (await api.blob(`/files/${fileId}`)).data,
    staleTime: 5 * 60_000,
    retry: false,
  });
  useEffect(() => {
    if (!q.data) return;
    const u = URL.createObjectURL(q.data);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [q.data]);
  if (q.isError) return <Text c="red.7">{t('pending.photoFailed')}</Text>;
  if (!url) return <Skeleton height={160} />;
  return (
    <img src={url} alt={alt} style={{ maxWidth: '100%', maxHeight: 260, objectFit: 'contain' }} />
  );
};
