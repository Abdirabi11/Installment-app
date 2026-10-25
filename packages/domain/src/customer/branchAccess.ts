import { err, ok, type Result } from '../result.js';








export type BranchAccessGrantError =
  | 'TARGET_IS_HOME_BRANCH' 
  | 'ALREADY_GRANTED' 
  | 'BRANCH_INACTIVE'; 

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
  | 'BRANCH_HAS_OPEN_FILES'; 

export type BranchAccessRevokeFacts = {
  revoked: boolean;
  
  
  
  openFilesInBranch: number;
};

export const decideBranchAccessRevoke = (f: BranchAccessRevokeFacts): Result<true, BranchAccessRevokeError> => {
  if (f.revoked) return err('ALREADY_REVOKED');
  if (f.openFilesInBranch > 0) return err('BRANCH_HAS_OPEN_FILES');
  return ok(true);
};





export const isFileBranchAuthorized = (
  fileBranchId: string,
  homeBranchId: string,
  activeGrantBranchIds: readonly string[],
): boolean => fileBranchId === homeBranchId || activeGrantBranchIds.includes(fileBranchId);
