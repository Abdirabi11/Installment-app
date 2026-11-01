import type { CustomerTypeInput, RiskLevelInput } from '@alacak-takip/shared';
import type { ListFilterParams } from './list-filters';

// Mirrors packages/api/src/services/customer.service.ts's CustomerListDto —
// list/search results never carry decrypted PII, only hasNationalId/
// hasPassport/hasTaxNo flags (§6.2's blind-index design: the plaintext
// only ever leaves the server on a single-record detail fetch).
export type CustomerListItem = {
  id: string;
  customerNo: string;
  type: CustomerTypeInput;
  fullName: string;
  phone: string;
  email: string | null;
  branchId: string;
  assignedUserId: string | null;
  riskLevel: RiskLevelInput;
  hasNationalId: boolean;
  hasPassport: boolean;
  hasTaxNo: boolean;
  createdAt: string;
};

// CustomerDetailDto — adds the decrypted PII fields (nationalId/passportNo/
// taxNo) that only ever appear on a GET of one specific customer.
export type CustomerDetail = CustomerListItem & {
  phoneAlt: string | null;
  address: string | null;
  notes: string | null;
  preferredLanguage: 'TR' | 'EN';
  communicationConsent: boolean;
  consentUpdatedAt: string | null;
  channelPreference: 'SMS' | 'EMAIL';
  nationalId: string | null;
  passportNo: string | null;
  taxNo: string | null;
};

export type CustomerSearchResult = {
  items: CustomerListItem[];
  total: number;
  page: number;
  pageSize: number;
};

// Outgoing GET /customers query params — plain strings/numbers, not
// SearchCustomerInput (packages/shared's inferred type applies page/
// pageSize's Zod .default(), which is the server's *parsed output* shape,
// not what a caller building the request actually has before defaults).
export type CustomerSearchParams = ListFilterParams & {
  q?: string;
  // §30 drill-down from the aging report.
  agingBucket?: string;
  type?: 'TEDAVI' | 'ORTODONTI';
  nationalId?: string;
  passportNo?: string;
  taxNo?: string;
  branchId?: string;
  riskLevel?: RiskLevelInput;
  page?: number;
  pageSize?: number;
};

// §13.1 shared customer profile — GET /customers/:id/branch-access
// (customerBranchAccess.service.ts). The home branch owns the customer; each
// grant lets one more branch see the profile and open its own files.
// Branch staff receive active grants only; ACCOUNTING / GM the history too.
export type CustomerBranchAccess = {
  id: string;
  branchId: string;
  branchName: string;
  assignedUserId: string | null;
  assignedUserName: string | null;
  reason: string;
  grantedAt: string;
  grantedByName: string | null;
  revokedAt: string | null;
  revokedByName: string | null;
  revokeReason: string | null;
};

export type CustomerBranchAccessList = {
  homeBranch: { id: string; name: string };
  grants: CustomerBranchAccess[];
};
