import { describe, expect, it } from 'vitest';

import { homePathFor } from '../src/lib/home-path';

describe('homePathFor', () => {
  it('sends the Sistem Yöneticisi to Kullanıcılar', () => {
    expect(homePathFor('SYSTEM_ADMIN')).toBe('/admin/users');
  });

  it.each(['COLLECTION_AGENT', 'BRANCH_MANAGER', 'ACCOUNTING', 'GENERAL_MANAGER'] as const)('sends %s to the dashboard', (role) => {
    expect(homePathFor(role)).toBe('/');
  });
});
