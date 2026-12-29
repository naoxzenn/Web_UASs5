-- AlterTable
ALTER TABLE `hotel_properties` ADD COLUMN `accommodation_type` VARCHAR(191) NOT NULL DEFAULT 'HOTEL';

-- AlterTable
ALTER TABLE `tour_packages` ADD COLUMN `tour_type` VARCHAR(191) NULL;

-- CreateTable
CREATE TABLE `vehicle_features` (
    `id` CHAR(36) NOT NULL,
    `vehicle_id` CHAR(36) NOT NULL,
    `name` VARCHAR(191) NOT NULL,

    INDEX `vehicle_features_name_idx`(`name`),
    UNIQUE INDEX `vehicle_features_vehicle_id_name_key`(`vehicle_id`, `name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `vehicle_features` ADD CONSTRAINT `vehicle_features_vehicle_id_fkey` FOREIGN KEY (`vehicle_id`) REFERENCES `vehicles`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
