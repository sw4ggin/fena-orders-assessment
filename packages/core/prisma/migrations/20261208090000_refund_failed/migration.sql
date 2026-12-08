-- A refund that ran out of attempts: visible and re-drivable, like a dead email (docs/DECISIONS.md).
ALTER TYPE "RefundStatus" ADD VALUE 'failed';
