-- AlterTable
ALTER TABLE `reviews`
  ADD COLUMN `moderation_reason` TEXT NULL,
  ADD COLUMN `partner_reply` TEXT NULL,
  ADD COLUMN `partner_replied_by` CHAR(36) NULL,
  ADD COLUMN `partner_replied_at` DATETIME(3) NULL,
  ADD COLUMN `partner_reply_updated_at` DATETIME(3) NULL,
  ADD INDEX `reviews_listing_id_status_rating_idx`(`listing_id`, `status`, `rating`),
  ADD INDEX `reviews_customer_id_created_at_idx`(`customer_id`, `created_at`);
