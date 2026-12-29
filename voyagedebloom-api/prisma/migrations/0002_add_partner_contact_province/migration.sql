-- AlterTable
ALTER TABLE `partner_applications` ADD COLUMN `contact_person` VARCHAR(191) NULL,
    ADD COLUMN `province` VARCHAR(191) NULL;

-- AlterTable
ALTER TABLE `partners` ADD COLUMN `contact_person` VARCHAR(191) NULL,
    ADD COLUMN `province` VARCHAR(191) NULL;
