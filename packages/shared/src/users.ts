import { z } from 'zod';
import { usernameSchema } from './auth';
import { paginationSchema } from './pagination';

// إدارة مستخدمي الشركة. كلمة المرور لا يرسلها العميل أبداً: يولّدها الخادم مؤقتة وتُعرض مرة واحدة.
// Company user management. The client never sends a password: the server generates a temporary one and shows it once.
const displayNameSchema = z.string().trim().min(1).max(120);

export const createUserSchema = z
  .object({ username: usernameSchema, displayName: displayNameSchema })
  .strict();

export const updateUserSchema = z
  .object({
    version: z.number().int().positive(),
    displayName: displayNameSchema.optional(),
    active: z.boolean().optional(),
  })
  .strict()
  .refine((v) => v.displayName !== undefined || v.active !== undefined, {
    message: 'Nothing to update',
  });

export const USER_SORTS = ['username', 'displayName', 'createdAt'] as const;
export const userListQuerySchema = paginationSchema.extend({
  q: z.string().trim().max(100).optional(),
  active: z.enum(['true', 'false']).optional(),
  sort: z.enum(USER_SORTS).default('username'),
  dir: z.enum(['asc', 'desc']).default('asc'),
});

export type CreateUserInput = z.infer<typeof createUserSchema>;
export type UpdateUserInput = z.infer<typeof updateUserSchema>;
export type UserListQuery = z.infer<typeof userListQuerySchema>;
