-- Two-stage refund approval: Sales Manager, then Accounts.
ALTER TYPE "CustomerRefundStatus" ADD VALUE IF NOT EXISTS 'PENDING_ACCOUNTS' AFTER 'PENDING_APPROVAL';
