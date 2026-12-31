-- AlterTable
ALTER TABLE `listing_images`
  ADD COLUMN `format` VARCHAR(20) NULL,
  ADD COLUMN `width` INT NULL,
  ADD COLUMN `height` INT NULL,
  ADD COLUMN `file_size` INT NULL,
  ADD UNIQUE INDEX `listing_images_listing_id_public_id_key`(`listing_id`, `public_id`);
