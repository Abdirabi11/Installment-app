import { err, ok, type Result } from '../result.js';

// §13.1 single-branch rule (client, 2026-10). A customer has one home branch
// (Customer.branchId). Another branch works the same customer only through
// an active access grant made by ACCOUNTING or GENERAL_MANAGER — never by
// registering a second profile, which TCKN / VKN / phone uniqueness refuses.
// Pure decisions; the service loads the facts under row locks and applies
// the result.

export type BranchAccessGrantError =
  | 'TARGET_IS_HOME_BRANCH' // the branch already owns the customer
  | 'ALREADY_GRANTED' //       an active grant for that branch exists
  | 'BRANCH_INACTIVE'; //      a closed branch receives no new customers

export type BranchAccessGrantFacts = {
  homeBranchId: string;
  targetBranchId: string;
  targetBranchActive: boolean;
  activeGrantBranchIds: readonly string[];
};

export const decideBranchAccessGrant = (f: BranchAccessGrantFacts): Result<true, BranchAccessGrantError> => {
  if (f.targetBranchId === f.homeBranchId) return err('TARGET_IS_HOME_BRANCH');
  if (f.activeGrantBranchIds.includes(f.targetBranchId)) return err('ALREADY_GRANTED');
  if (!f.targetBranchActive) return err('BRANCH_INACTIVE');
  return ok(true);
};

export type BranchAccessRevokeError =
  | 'ALREADY_REVOKED'
  | 'BRANCH_HAS_OPEN_FILES'; // revoking would strand that branch's live files

export type BranchAccessRevokeFacts = {
  revoked: boolean;
  // DRAFT or ACTIVE files of this customer held by the granted branch. While
  // any exist the branch still needs the profile (promises, interactions,
  // documents are customer-level), so access cannot be taken away under it.
  openFilesInBranch: number;
};

export const decideBranchAccessRevoke = (f: BranchAccessRevokeFacts): Result<true, BranchAccessRevokeError> => {
  if (f.revoked) return err('ALREADY_REVOKED');
  if (f.openFilesInBranch > 0) return err('BRANCH_HAS_OPEN_FILES');
  return ok(true);
};

// A receivable file may only be opened in the customer's home branch or a
// branch holding an active grant — for every role, ACCOUNTING and
// GENERAL_MANAGER included: their override is the grant itself, made on the
// record and audited, not a file quietly opened elsewhere.
export const isFileBranchAuthorized = (
  fileBranchId: string,
  homeBranchId: string,
  activeGrantBranchIds: readonly string[],
): boolean => fileBranchId === homeBranchId || activeGrantBranchIds.includes(fileBranchId);
