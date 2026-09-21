-- CreateEnum
CREATE TYPE "Role" AS ENUM ('COLLECTION_AGENT', 'BRANCH_MANAGER', 'ACCOUNTING', 'GENERAL_MANAGER', 'SYSTEM_ADMIN');

-- CreateEnum
CREATE TYPE "Permission" AS ENUM ('DEBT_REDUCE', 'DEBT_WRITE_OFF', 'COLLECTION_CANCEL', 'REFUND_ISSUE', 'RESTRUCTURE_APPROVE', 'DUE_DATE_CHANGE', 'LEGAL_TRANSFER', 'FILE_CLOSE');

-- CreateEnum
CREATE TYPE "CustomerType" AS ENUM ('INDIVIDUAL', 'COMPANY');

-- CreateEnum
CREATE TYPE "RiskLevel" AS ENUM ('LOW', 'MEDIUM', 'HIGH', 'VERY_HIGH');

-- CreateEnum
CREATE TYPE "ReceivableType" AS ENUM ('TREATMENT', 'PRODUCT', 'SERVICE', 'CURRENT_ACCOUNT', 'CONTRACT', 'OTHER');

-- CreateEnum
CREATE TYPE "FileStatus" AS ENUM ('DRAFT', 'ACTIVE', 'COMPLETED', 'WRITTEN_OFF', 'CANCELLED');

-- CreateEnum
CREATE TYPE "LegalStatus" AS ENUM ('NONE', 'CANDIDATE', 'TRANSFERRED', 'IN_PROCEEDINGS', 'RESOLVED');

-- CreateEnum
CREATE TYPE "PlanType" AS ENUM ('EQUAL', 'CUSTOM', 'HYBRID');

-- CreateEnum
CREATE TYPE "IntervalType" AS ENUM ('WEEKLY', 'BIWEEKLY', 'MONTHLY', 'BIMONTHLY', 'QUARTERLY', 'CUSTOM');

-- CreateEnum
CREATE TYPE "PlanStatus" AS ENUM ('DRAFT', 'ACTIVE', 'SUPERSEDED', 'CANCELLED', 'COMPLETED');

-- CreateEnum
CREATE TYPE "InstallmentStatus" AS ENUM ('PENDING', 'DUE_TODAY', 'PAID', 'PAID_EARLY', 'PARTIAL', 'PARTIAL_OVERDUE', 'OVERDUE', 'CANCELLED');

-- CreateEnum
CREATE TYPE "PaymentMethod" AS ENUM ('CASH', 'TRANSFER', 'EFT', 'CREDIT_CARD', 'CHEQUE', 'PROMISSORY_NOTE', 'OTHER');

-- CreateEnum
CREATE TYPE "LedgerEntryType" AS ENUM ('DEBT', 'COLLECTION', 'REFUND', 'WRITE_OFF', 'DISCOUNT', 'ADVANCE_IN', 'ADVANCE_APPLIED', 'REVERSAL');

-- CreateEnum
CREATE TYPE "PromiseStatus" AS ENUM ('PENDING', 'KEPT', 'PARTIALLY_KEPT', 'BROKEN', 'CANCELLED');

-- CreateEnum
CREATE TYPE "Channel" AS ENUM ('PHONE', 'WHATSAPP', 'SMS', 'EMAIL', 'IN_PERSON', 'OTHER');

-- CreateEnum
CREATE TYPE "InteractionOutcome" AS ENUM ('UNREACHABLE', 'WILL_PAY', 'PAID_TO_VERIFY', 'PROMISE_GIVEN', 'WILL_PAY_PARTIAL', 'DISPUTES', 'REQUESTS_RESTRUCTURE', 'LEGAL_MATTER', 'WRONG_RECORD', 'OTHER');

-- CreateEnum
CREATE TYPE "TaskType" AS ENUM ('OVERDUE_CALL', 'PROMISE_FOLLOWUP', 'DOCUMENT_REQUEST', 'LEGAL_PREP', 'OTHER');

-- CreateEnum
CREATE TYPE "Priority" AS ENUM ('LOW', 'NORMAL', 'HIGH', 'URGENT');

-- CreateEnum
CREATE TYPE "TaskStatus" AS ENUM ('OPEN', 'IN_PROGRESS', 'DONE', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ApprovalStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "DocumentType" AS ENUM ('CONTRACT', 'TREATMENT_PLAN', 'INVOICE', 'ID_CARD', 'PASSPORT', 'PROMISSORY_NOTE', 'PAYMENT_UNDERTAKING', 'RECEIPT', 'LEGAL_DOC', 'OTHER');

-- CreateTable
CREATE TABLE "Branch" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Branch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "User" (
    "id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "fullName" TEXT NOT NULL,
    "role" "Role" NOT NULL,
    "branchId" UUID,
    "totpSecret" TEXT,
    "totpEnabled" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "lastLoginAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Session" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "refreshTokenHash" TEXT NOT NULL,
    "familyId" UUID NOT NULL,
    "ip" TEXT,
    "userAgent" TEXT,
    "stepUpAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UserPermission" (
    "userId" UUID NOT NULL,
    "permission" "Permission" NOT NULL,
    "grantedBy" UUID NOT NULL,
    "grantedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3),

    CONSTRAINT "UserPermission_pkey" PRIMARY KEY ("userId","permission")
);

-- CreateTable
CREATE TABLE "Customer" (
    "id" UUID NOT NULL,
    "customerNo" TEXT NOT NULL,
    "type" "CustomerType" NOT NULL,
    "fullName" TEXT NOT NULL,
    "nationalIdEnc" TEXT,
    "nationalIdIdx" TEXT,
    "passportEnc" TEXT,
    "passportIdx" TEXT,
    "taxNoEnc" TEXT,
    "phone" TEXT NOT NULL,
    "phoneAlt" TEXT,
    "email" TEXT,
    "address" TEXT,
    "branchId" UUID NOT NULL,
    "assignedUserId" UUID,
    "riskLevel" "RiskLevel" NOT NULL DEFAULT 'LOW',
    "riskScore" INTEGER NOT NULL DEFAULT 0,
    "riskComputedAt" TIMESTAMP(3),
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "Customer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReceivableFile" (
    "id" UUID NOT NULL,
    "fileNo" TEXT NOT NULL,
    "customerId" UUID NOT NULL,
    "branchId" UUID NOT NULL,
    "assignedUserId" UUID,
    "type" "ReceivableType" NOT NULL,
    "description" TEXT,
    "currency" CHAR(3) NOT NULL,
    "totalAmount" DECIMAL(18,2) NOT NULL,
    "downPayment" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "status" "FileStatus" NOT NULL DEFAULT 'DRAFT',
    "legalStatus" "LegalStatus" NOT NULL DEFAULT 'NONE',
    "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedAt" TIMESTAMP(3),

    CONSTRAINT "ReceivableFile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InstallmentPlan" (
    "id" UUID NOT NULL,
    "fileId" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "planType" "PlanType" NOT NULL,
    "intervalType" "IntervalType" NOT NULL,
    "fixedDueDay" INTEGER,
    "installmentCount" INTEGER NOT NULL,
    "status" "PlanStatus" NOT NULL DEFAULT 'DRAFT',
    "supersedesId" UUID,
    "restructureId" UUID,
    "activatedAt" TIMESTAMP(3),
    "activatedById" UUID,

    CONSTRAINT "InstallmentPlan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Installment" (
    "id" UUID NOT NULL,
    "planId" UUID NOT NULL,
    "seq" INTEGER NOT NULL,
    "dueDate" DATE NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "paidAmount" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "status" "InstallmentStatus" NOT NULL DEFAULT 'PENDING',

    CONSTRAINT "Installment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Collection" (
    "id" UUID NOT NULL,
    "receiptNo" TEXT NOT NULL,
    "fileId" UUID NOT NULL,
    "customerId" UUID NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "paidAt" DATE NOT NULL,
    "method" "PaymentMethod" NOT NULL,
    "accountId" UUID,
    "isDownPayment" BOOLEAN NOT NULL DEFAULT false,
    "description" TEXT,
    "documentId" UUID,
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "idempotencyKey" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "cancelledById" UUID,
    "cancellationNote" TEXT,
    "replacesId" UUID,

    CONSTRAINT "Collection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CollectionAllocation" (
    "id" UUID NOT NULL,
    "collectionId" UUID NOT NULL,
    "installmentId" UUID NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "isReversal" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CollectionAllocation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LedgerEntry" (
    "id" UUID NOT NULL,
    "customerId" UUID NOT NULL,
    "fileId" UUID,
    "entryDate" DATE NOT NULL,
    "entryType" "LedgerEntryType" NOT NULL,
    "debit" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "credit" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "currency" CHAR(3) NOT NULL,
    "description" TEXT NOT NULL,
    "sourceType" TEXT NOT NULL,
    "sourceId" UUID NOT NULL,
    "reversesId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LedgerEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CustomerAdvance" (
    "id" UUID NOT NULL,
    "customerId" UUID NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "usedAmount" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "currency" CHAR(3) NOT NULL,
    "sourceCollectionId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CustomerAdvance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Refund" (
    "id" UUID NOT NULL,
    "fileId" UUID NOT NULL,
    "customerId" UUID NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "refundedAt" DATE NOT NULL,
    "reason" TEXT NOT NULL,
    "method" "PaymentMethod" NOT NULL,
    "accountId" UUID,
    "approvedById" UUID NOT NULL,
    "documentId" UUID,
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Refund_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentPromise" (
    "id" UUID NOT NULL,
    "customerId" UUID NOT NULL,
    "fileId" UUID,
    "promisedAt" DATE NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "interviewAt" DATE NOT NULL,
    "channel" "Channel" NOT NULL,
    "ownerId" UUID NOT NULL,
    "status" "PromiseStatus" NOT NULL DEFAULT 'PENDING',
    "keptAmount" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "evaluatedAt" TIMESTAMP(3),
    "note" TEXT,

    CONSTRAINT "PaymentPromise_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Interaction" (
    "id" UUID NOT NULL,
    "customerId" UUID NOT NULL,
    "fileId" UUID,
    "taskId" UUID,
    "outcome" "InteractionOutcome" NOT NULL,
    "channel" "Channel" NOT NULL,
    "note" TEXT,
    "userId" UUID NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Interaction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CollectionTask" (
    "id" UUID NOT NULL,
    "customerId" UUID NOT NULL,
    "fileId" UUID NOT NULL,
    "type" "TaskType" NOT NULL,
    "dueDate" DATE NOT NULL,
    "ownerId" UUID NOT NULL,
    "priority" "Priority" NOT NULL DEFAULT 'NORMAL',
    "status" "TaskStatus" NOT NULL DEFAULT 'OPEN',
    "autoCreated" BOOLEAN NOT NULL DEFAULT false,
    "sourceKey" TEXT,
    "closedAt" TIMESTAMP(3),

    CONSTRAINT "CollectionTask_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RestructureRequest" (
    "id" UUID NOT NULL,
    "fileId" UUID NOT NULL,
    "currentBalance" DECIMAL(18,2) NOT NULL,
    "overdueBalance" DECIMAL(18,2) NOT NULL,
    "proposedCount" INTEGER NOT NULL,
    "proposedAmount" DECIMAL(18,2) NOT NULL,
    "firstDueDate" DATE NOT NULL,
    "reason" TEXT NOT NULL,
    "status" "ApprovalStatus" NOT NULL DEFAULT 'PENDING',
    "requestedById" UUID NOT NULL,
    "decidedById" UUID,
    "decisionNote" TEXT,
    "decidedAt" TIMESTAMP(3),
    "newPlanId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RestructureRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LegalCase" (
    "id" UUID NOT NULL,
    "fileId" UUID NOT NULL,
    "transferredAt" DATE NOT NULL,
    "debtAmount" DECIMAL(18,2) NOT NULL,
    "overdueAmount" DECIMAL(18,2) NOT NULL,
    "lastPaymentAt" DATE,
    "lastContactAt" DATE,
    "transferredById" UUID NOT NULL,
    "note" TEXT,
    "status" "LegalStatus" NOT NULL DEFAULT 'TRANSFERRED',

    CONSTRAINT "LegalCase_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Document" (
    "id" UUID NOT NULL,
    "fileId" UUID,
    "customerId" UUID,
    "type" "DocumentType" NOT NULL,
    "fileName" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "uploadedById" UUID NOT NULL,
    "uploadedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Document_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DocumentAccess" (
    "id" BIGSERIAL NOT NULL,
    "documentId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "ip" TEXT,
    "accessedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DocumentAccess_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" BIGSERIAL NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "userId" UUID,
    "action" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "oldValue" JSONB,
    "newValue" JSONB,
    "ip" TEXT,
    "userAgent" TEXT,
    "requestId" TEXT,
    "note" TEXT,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DomainEventLog" (
    "id" BIGSERIAL NOT NULL,
    "eventType" TEXT NOT NULL,
    "aggregateId" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "requestId" TEXT,
    "emittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DomainEventLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WebhookSubscription" (
    "id" UUID NOT NULL,
    "url" TEXT NOT NULL,
    "events" TEXT[],
    "secret" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WebhookSubscription_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WebhookDelivery" (
    "id" BIGSERIAL NOT NULL,
    "subscriptionId" UUID NOT NULL,
    "eventType" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "attempt" INTEGER NOT NULL DEFAULT 0,
    "statusCode" INTEGER,
    "error" TEXT,
    "deliveredAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WebhookDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdempotencyRecord" (
    "key" TEXT NOT NULL,
    "userId" UUID NOT NULL,
    "endpoint" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "responseCode" INTEGER NOT NULL,
    "responseBody" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IdempotencyRecord_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "SystemSetting" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedBy" UUID,

    CONSTRAINT "SystemSetting_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE UNIQUE INDEX "Branch_code_key" ON "Branch"("code");

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE UNIQUE INDEX "Session_refreshTokenHash_key" ON "Session"("refreshTokenHash");

-- CreateIndex
CREATE INDEX "Session_userId_revokedAt_idx" ON "Session"("userId", "revokedAt");

-- CreateIndex
CREATE UNIQUE INDEX "Customer_customerNo_key" ON "Customer"("customerNo");

-- CreateIndex
CREATE INDEX "Customer_branchId_assignedUserId_idx" ON "Customer"("branchId", "assignedUserId");

-- CreateIndex
CREATE INDEX "Customer_phone_idx" ON "Customer"("phone");

-- CreateIndex
CREATE INDEX "Customer_nationalIdIdx_idx" ON "Customer"("nationalIdIdx");

-- CreateIndex
CREATE INDEX "Customer_riskLevel_idx" ON "Customer"("riskLevel");

-- CreateIndex
CREATE UNIQUE INDEX "ReceivableFile_fileNo_key" ON "ReceivableFile"("fileNo");

-- CreateIndex
CREATE INDEX "ReceivableFile_customerId_idx" ON "ReceivableFile"("customerId");

-- CreateIndex
CREATE INDEX "ReceivableFile_branchId_status_idx" ON "ReceivableFile"("branchId", "status");

-- CreateIndex
CREATE INDEX "ReceivableFile_legalStatus_idx" ON "ReceivableFile"("legalStatus");

-- CreateIndex
CREATE UNIQUE INDEX "InstallmentPlan_supersedesId_key" ON "InstallmentPlan"("supersedesId");

-- CreateIndex
CREATE UNIQUE INDEX "InstallmentPlan_fileId_version_key" ON "InstallmentPlan"("fileId", "version");

-- CreateIndex
CREATE INDEX "Installment_dueDate_status_idx" ON "Installment"("dueDate", "status");

-- CreateIndex
CREATE UNIQUE INDEX "Installment_planId_seq_key" ON "Installment"("planId", "seq");

-- CreateIndex
CREATE UNIQUE INDEX "Collection_receiptNo_key" ON "Collection"("receiptNo");

-- CreateIndex
CREATE UNIQUE INDEX "Collection_idempotencyKey_key" ON "Collection"("idempotencyKey");

-- CreateIndex
CREATE INDEX "Collection_fileId_paidAt_idx" ON "Collection"("fileId", "paidAt");

-- CreateIndex
CREATE INDEX "Collection_paidAt_createdById_idx" ON "Collection"("paidAt", "createdById");

-- CreateIndex
CREATE INDEX "Collection_cancelledAt_idx" ON "Collection"("cancelledAt");

-- CreateIndex
CREATE INDEX "CollectionAllocation_installmentId_idx" ON "CollectionAllocation"("installmentId");

-- CreateIndex
CREATE INDEX "LedgerEntry_customerId_entryDate_idx" ON "LedgerEntry"("customerId", "entryDate");

-- CreateIndex
CREATE INDEX "LedgerEntry_fileId_entryDate_idx" ON "LedgerEntry"("fileId", "entryDate");

-- CreateIndex
CREATE INDEX "PaymentPromise_promisedAt_status_idx" ON "PaymentPromise"("promisedAt", "status");

-- CreateIndex
CREATE INDEX "Interaction_customerId_occurredAt_idx" ON "Interaction"("customerId", "occurredAt");

-- CreateIndex
CREATE UNIQUE INDEX "CollectionTask_sourceKey_key" ON "CollectionTask"("sourceKey");

-- CreateIndex
CREATE INDEX "CollectionTask_ownerId_status_dueDate_idx" ON "CollectionTask"("ownerId", "status", "dueDate");

-- CreateIndex
CREATE UNIQUE INDEX "LegalCase_fileId_key" ON "LegalCase"("fileId");

-- CreateIndex
CREATE INDEX "DocumentAccess_documentId_accessedAt_idx" ON "DocumentAccess"("documentId", "accessedAt");

-- CreateIndex
CREATE INDEX "audit_logs_entityType_entityId_occurredAt_idx" ON "audit_logs"("entityType", "entityId", "occurredAt");

-- CreateIndex
CREATE INDEX "audit_logs_userId_occurredAt_idx" ON "audit_logs"("userId", "occurredAt");

-- CreateIndex
CREATE INDEX "audit_logs_action_occurredAt_idx" ON "audit_logs"("action", "occurredAt");

-- CreateIndex
CREATE INDEX "DomainEventLog_eventType_emittedAt_idx" ON "DomainEventLog"("eventType", "emittedAt");

-- CreateIndex
CREATE INDEX "DomainEventLog_aggregateId_idx" ON "DomainEventLog"("aggregateId");

-- CreateIndex
CREATE INDEX "WebhookDelivery_subscriptionId_createdAt_idx" ON "WebhookDelivery"("subscriptionId", "createdAt");

-- CreateIndex
CREATE INDEX "IdempotencyRecord_expiresAt_idx" ON "IdempotencyRecord"("expiresAt");

-- AddForeignKey
ALTER TABLE "User" ADD CONSTRAINT "User_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Session" ADD CONSTRAINT "Session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserPermission" ADD CONSTRAINT "UserPermission_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReceivableFile" ADD CONSTRAINT "ReceivableFile_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReceivableFile" ADD CONSTRAINT "ReceivableFile_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InstallmentPlan" ADD CONSTRAINT "InstallmentPlan_fileId_fkey" FOREIGN KEY ("fileId") REFERENCES "ReceivableFile"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Installment" ADD CONSTRAINT "Installment_planId_fkey" FOREIGN KEY ("planId") REFERENCES "InstallmentPlan"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Collection" ADD CONSTRAINT "Collection_fileId_fkey" FOREIGN KEY ("fileId") REFERENCES "ReceivableFile"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CollectionAllocation" ADD CONSTRAINT "CollectionAllocation_collectionId_fkey" FOREIGN KEY ("collectionId") REFERENCES "Collection"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CollectionAllocation" ADD CONSTRAINT "CollectionAllocation_installmentId_fkey" FOREIGN KEY ("installmentId") REFERENCES "Installment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LedgerEntry" ADD CONSTRAINT "LedgerEntry_fileId_fkey" FOREIGN KEY ("fileId") REFERENCES "ReceivableFile"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerAdvance" ADD CONSTRAINT "CustomerAdvance_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Refund" ADD CONSTRAINT "Refund_fileId_fkey" FOREIGN KEY ("fileId") REFERENCES "ReceivableFile"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentPromise" ADD CONSTRAINT "PaymentPromise_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Interaction" ADD CONSTRAINT "Interaction_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Document" ADD CONSTRAINT "Document_fileId_fkey" FOREIGN KEY ("fileId") REFERENCES "ReceivableFile"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentAccess" ADD CONSTRAINT "DocumentAccess_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "Document"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WebhookDelivery" ADD CONSTRAINT "WebhookDelivery_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "WebhookSubscription"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

