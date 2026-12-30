-- AlterTable
ALTER TABLE `commissions` ADD COLUMN `currency` VARCHAR(191) NOT NULL DEFAULT 'IDR';

-- AlterTable
ALTER TABLE `partner_ledger_entries` ADD COLUMN `currency` VARCHAR(191) NOT NULL DEFAULT 'IDR';

-- CreateIndex
CREATE INDEX `partner_ledger_entries_partner_id_entry_type_created_at_idx` ON `partner_ledger_entries`(`partner_id`, `entry_type`, `created_at`);

-- CreateIndex
CREATE UNIQUE INDEX `partner_ledger_entries_entry_type_reference_type_reference_i_key` ON `partner_ledger_entries`(`entry_type`, `reference_type`, `reference_id`);
