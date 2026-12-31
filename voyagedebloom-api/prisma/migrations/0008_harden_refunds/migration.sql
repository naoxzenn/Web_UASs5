-- AlterTable
ALTER TABLE `refunds`
  ADD COLUMN `processing_started_at` DATETIME(3) NULL,
  ADD COLUMN `failure_code` VARCHAR(100) NULL,
  ADD COLUMN `failure_reason` TEXT NULL,
  ADD UNIQUE INDEX `refunds_external_refund_id_key`(`external_refund_id`);
