-- AlterTable
ALTER TABLE `cancellation_policies`
  ADD COLUMN `is_active` BOOLEAN NOT NULL DEFAULT true,
  ADD INDEX `cancellation_policies_is_active_idx`(`is_active`);
