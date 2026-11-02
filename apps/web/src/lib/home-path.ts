import type { Role } from './auth-types';

// Where a signed-in user "lives": the dashboard ("/") for every role with
// financial data, Kullanıcılar for the Sistem Yöneticisi (§34: Kullanıcı,
// Rol, Yetki, Sistem ayarları — no financial data, §13.2). Used by login,
// change-password and the dashboard's own redirect, so an admin never
// requests the dashboard API (each 403 would log a PERMISSION_DENIED event).
export const homePathFor = (role: Role | undefined | null): string => (role === 'SYSTEM_ADMIN' ? '/admin/users' : '/');
