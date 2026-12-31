-- AlterTable
ALTER TABLE `notifications`
  ADD COLUMN `email_status` ENUM('NOT_REQUIRED', 'PENDING', 'PROCESSING', 'SENT', 'FAILED') NOT NULL DEFAULT 'NOT_REQUIRED',
  ADD COLUMN `email_attempts` INT NOT NULL DEFAULT 0,
  ADD COLUMN `email_next_retry_at` DATETIME(3) NULL,
  ADD COLUMN `email_sent_at` DATETIME(3) NULL,
  ADD COLUMN `email_processing_at` DATETIME(3) NULL,
  ADD COLUMN `email_last_error` TEXT NULL,
  ADD INDEX `notifications_email_status_email_next_retry_at_idx`(`email_status`, `email_next_retry_at`);
