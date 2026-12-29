-- AlterTable
ALTER TABLE `bookings` ADD COLUMN `service_snapshot` JSON NULL;

-- CreateIndex
CREATE INDEX `bookings_listing_id_status_idx` ON `bookings`(`listing_id`, `status`);
