-- CreateIndex
CREATE INDEX `hotel_properties_accommodation_type_idx` ON `hotel_properties`(`accommodation_type`);

-- CreateIndex
CREATE INDEX `listings_publication_status_average_rating_idx` ON `listings`(`publication_status`, `average_rating`);

-- CreateIndex
CREATE INDEX `listings_publication_status_created_at_idx` ON `listings`(`publication_status`, `created_at`);

-- CreateIndex
CREATE INDEX `tour_packages_tour_type_idx` ON `tour_packages`(`tour_type`);
