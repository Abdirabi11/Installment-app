import { create } from 'zustand';

import type { AuthUser } from '@/lib/auth-types';

type AuthState = {
  user: AuthUser | null;
  // In memory only — never persisted to localStorage/sessionStorage. A
  // refresh of the page always starts with accessToken: null and relies on
  // the httpOnly refresh cookie (via /auth/refresh) to get a new one, which
  // is exactly the point: an XSS payload that can read localStorage cannot
  // read this or the httpOnly cookie.
  accessToken: string | null;
  setSession: (user: AuthUser, accessToken: string) => void;
  setAccessToken: (accessToken: string) => void;
  clearSession: () => void;
};

// Zustand rather than React Context specifically because the Axios
// interceptor (lib/api-client.ts) is a plain module, not a component or
// hook — it needs to read and write auth state from outside React's render
// tree via useAuthStore.getState()/.setState(), which Context alone cannot
// do without also threading a ref through the app.
export const useAuthStore = create<AuthState>((set) => ({
  user: null,
  accessToken: null,
  setSession: (user, accessToken) => set({ user, accessToken }),
  setAccessToken: (accessToken) => set({ accessToken }),
  clearSession: () => set({ user: null, accessToken: null }),
}));
