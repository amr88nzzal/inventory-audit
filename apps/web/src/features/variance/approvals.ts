import { useQuery } from '@tanstack/react-query';
import { api } from '../../api/client';

export interface ApprovalItem {
  itemId: string;
  barcode: string;
  name: string;
  baseUnit: string;
  difference: string;
  unitPrice: string;
  value: string;
  approved: boolean;
  reasonName: string | null;
  note: string | null;
  approvedBy: string | null;
}
export interface ApprovalsData {
  threshold: string | null;
  items: ApprovalItem[];
}

// الفروقات الكبيرة وحالة اعتمادها؛ تفشل بصمت (للمشرف فقط) فلا تكسر صفحة النتائج.
// Large variances and their approval state; fails silently (supervisors only) so it never breaks the results page.
export const useVarianceApprovals = (taskId: string) =>
  useQuery({
    queryKey: ['variance-approvals', taskId],
    queryFn: async () => (await api.get<ApprovalsData>(`/tasks/${taskId}/variance-approvals`)).data,
    retry: false,
  });
