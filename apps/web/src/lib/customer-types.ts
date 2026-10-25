import type { CustomerTypeInput, RiskLevelInput } from '@alacak-takip/shared';
import type { ListFilterParams } from './list-filters';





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





export type CustomerSearchParams = ListFilterParams & {
  q?: string;
  nationalId?: string;
  passportNo?: string;
  taxNo?: string;
  branchId?: string;
  riskLevel?: RiskLevelInput;
  page?: number;
  pageSize?: number;
};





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
