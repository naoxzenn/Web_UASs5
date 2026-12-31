# Graph Report - voyagedebloom-api  (2026-12-30)

## Corpus Check
- 156 files · ~93,716 words
- Verdict: corpus is large enough that graph structure adds value.
- Unclassified: 21 file(s) not represented in the graph (top: (none) 17, .example 1, .toml 1)

## Summary
- 1224 nodes · 3773 edges · 39 communities (29 shown, 10 thin omitted)
- Extraction: 94% EXTRACTED · 6% INFERRED · 0% AMBIGUOUS · INFERRED: 234 edges (avg confidence: 0.85)
- Token cost: 0 input · 0 output

## Community Hubs (Navigation)
- Community 0
- Community 1
- Community 2
- Community 3
- Community 4
- Community 5
- Community 6
- Community 7
- Community 8
- Community 9
- Community 10
- Community 11
- Community 12
- Community 13
- Community 14
- Community 15
- Community 16
- Community 17
- Community 18
- Community 19
- Community 20
- Community 21
- Community 22
- Community 23
- Community 24
- Community 25
- Community 26
- Community 27
- Community 28
- Community 29
- Community 30
- Community 31
- Community 32
- Community 33
- Community 34
- Community 35
- Community 36
- Community 37

## God Nodes (most connected - your core abstractions)
1. `AuthenticatedUser` - 116 edges
2. `CurrentUser` - 108 edges
3. `@nestjs/common` - 78 edges
4. `Roles()` - 59 edges
5. `PaginationQueryDto` - 56 edges
6. `@prisma/client` - 54 edges
7. `PrismaService` - 50 edges
8. `buildPaginatedResult()` - 41 edges
9. `BookingsService` - 39 edges
10. `MailService` - 38 edges

## Surprising Connections (you probably didn't know these)
- `AdminController` --references--> `Roles()`  [EXTRACTED]
  src/modules/admin/admin.controller.ts → src/common/decorators/roles.decorator.ts
- `BookingListQueryDto` --inherits--> `PaginationQueryDto`  [EXTRACTED]
  src/modules/bookings/dto/booking.dto.ts → src/common/dto/pagination.dto.ts
- `CommissionsController` --references--> `Roles()`  [EXTRACTED]
  src/modules/commissions/commissions.controller.ts → src/common/decorators/roles.decorator.ts
- `PartnerCommissionsQueryDto` --inherits--> `PaginationQueryDto`  [EXTRACTED]
  src/modules/commissions/dto/commission.dto.ts → src/common/dto/pagination.dto.ts
- `PartnerLedgerQueryDto` --inherits--> `PaginationQueryDto`  [EXTRACTED]
  src/modules/commissions/dto/commission.dto.ts → src/common/dto/pagination.dto.ts

## Import Cycles
- None detected.

## Communities (39 total, 10 thin omitted)

### Community 0 - "Community 0"
Cohesion: 0.05
Nodes (10): AuthenticatedUser, CurrentUser, Roles(), BookingsController, AdminInventoryController, InventoryController, PublicInventoryController, NotificationListQueryDto (+2 more)

### Community 1 - "Community 1"
Cohesion: 0.07
Nodes (12): buildPaginatedResult(), PaginationQueryDto, AdminController, AdminService, AdminBookingsQueryDto, AdminCommissionsQueryDto, AdminLedgerQueryDto, AdminListingsQueryDto (+4 more)

### Community 2 - "Community 2"
Cohesion: 0.08
Nodes (13): AdminReviewQueryDto, CreateReviewDto, CustomerReviewQueryDto, ModerateReviewDto, PartnerReplyDto, PartnerReviewQueryDto, PublicReviewQueryDto, PublicReviewSort (+5 more)

### Community 3 - "Community 3"
Cohesion: 0.07
Nodes (9): CreateRefundRequestDto, ProcessPlatformRefundDto, RefundListQueryDto, RejectRefundDto, SubmitPartnerRefundProofDto, VerifyPartnerRefundDto, XenditRefundWebhookPayload, RefundsController (+1 more)

### Community 4 - "Community 4"
Cohesion: 0.09
Nodes (15): AddListingImageDto, CreateListingDto, CreateRoomTypeDto, HotelPropertyInputDto, ListingImageInputDto, LocationDto, PartnerListingsQueryDto, TourPackageInputDto (+7 more)

### Community 5 - "Community 5"
Cohesion: 0.06
Nodes (8): AppController, AppService, Public(), DiscoveryRecommendationQueryDto, SearchListingsDto, DiscoveryController, SearchController, SearchService

### Community 6 - "Community 6"
Cohesion: 0.11
Nodes (13): AdminInventoryQueryDto, CheckAvailabilityQueryDto, CreateTourDepartureDto, CreateTourScheduleDto, CreateVehicleMaintenanceDto, DateBlockDto, InventoryOverviewQueryDto, UpdateTourDepartureDto (+5 more)

### Community 7 - "Community 7"
Cohesion: 0.07
Nodes (17): @nestjs/common, ObserveInstrument, ObserveModule, LoggingInterceptor, DatabaseModule, AdminModule, AuditModule, AuthModule (+9 more)

### Community 8 - "Community 8"
Cohesion: 0.12
Nodes (10): sha256(), AuthController, AuthService, ForgotPasswordDto, GoogleAuthDto, LoginDto, RefreshTokenDto, RegisterDto (+2 more)

### Community 9 - "Community 9"
Cohesion: 0.09
Nodes (11): toSlug(), PrismaService, AuditService, CommissionsService, LISTING_DETAIL_INCLUDE, NotificationsModule, CreateNotificationInput, NotificationsService (+3 more)

### Community 10 - "Community 10"
Cohesion: 0.08
Nodes (4): BookingsService, BookingActionReasonDto, BookingListQueryDto, CreateBookingDto

### Community 11 - "Community 11"
Cohesion: 0.07
Nodes (39): author, description, devDependencies, @nestjs/cli@^12.0.0, @nestjs/mau@^0.2.6, @nestjs/schematics@^12.0.0, @nestjs/testing@^12.0.1, oxlint@^1.58.0 (+31 more)

### Community 12 - "Community 12"
Cohesion: 0.09
Nodes (5): CommissionsController, PartnerCommissionsQueryDto, PartnerLedgerQueryDto, ReportRemainingPaymentDto, VerifyRemainingPaymentDto

### Community 13 - "Community 13"
Cohesion: 0.11
Nodes (5): CreateDpPaymentDto, PaymentResponseDto, XenditInvoiceWebhookPayload, PaymentsController, PaymentsService

### Community 14 - "Community 14"
Cohesion: 0.14
Nodes (13): class-transformer, class-validator, @nestjs/core, @nestjs/swagger, @prisma/client, IS_PUBLIC_KEY, ROLES_KEY, PaginatedResult (+5 more)

### Community 15 - "Community 15"
Cohesion: 0.15
Nodes (17): argon2, @nestjs/config, vitest, generateBookingCode(), generateOpaqueToken(), safeCompare(), AuditLogInput, AuthResult (+9 more)

### Community 17 - "Community 17"
Cohesion: 0.07
Nodes (27): build, container_name, depends_on, env_file, ports, restart, postgres, POSTGRES_DB (+19 more)

### Community 18 - "Community 18"
Cohesion: 0.11
Nodes (4): UpdateProfileDto, UsersController, UsersModule, UsersService

### Community 19 - "Community 19"
Cohesion: 0.08
Nodes (26): dependencies, argon2@^0.45.3, class-transformer@^0.5.1, class-validator@^0.15.1, google-auth-library@^11.4.1, helmet@^9.0.0, @nestjs/common@^12.0.1, @nestjs/config@^12.1.2 (+18 more)

### Community 21 - "Community 21"
Cohesion: 0.10
Nodes (20): compilerOptions, allowSyntheticDefaultImports, declaration, emitDecoratorMetadata, esModuleInterop, experimentalDecorators, incremental, isolatedModules (+12 more)

### Community 22 - "Community 22"
Cohesion: 0.21
Nodes (5): @nestjs/platform-express@^12.0.1, @nestjs/platform-express, DeleteMediaAssetDto, GenerateUploadSignatureDto, MediaAssetQueryDto

### Community 24 - "Community 24"
Cohesion: 0.14
Nodes (14): scripts, build, deploy, format, lint, start, start:debug, start:dev (+6 more)

### Community 25 - "Community 25"
Cohesion: 0.15
Nodes (12): cloudinary@^2.12.0, cloudinary, UploadSignatureContext, LISTING, PARTNER, USER, ALLOWED_FORMAT_SET, ALLOWED_FORMATS (+4 more)

### Community 26 - "Community 26"
Cohesion: 0.24
Nodes (7): zod@^4.6.7, zod, AppConfiguration, buildConfiguration(), EnvConfig, envSchema, validateEnv()

### Community 28 - "Community 28"
Cohesion: 0.36
Nodes (4): @nestjs/jwt, @nestjs/testing, supertest, AppModule

### Community 31 - "Community 31"
Cohesion: 0.32
Nodes (4): rxjs@^7.8.1, rxjs, ApiResponse, ResponseInterceptor

### Community 32 - "Community 32"
Cohesion: 0.29
Nodes (6): env, node, rules, typescript/no-explicit-any, typescript/no-floating-promises, $schema

### Community 33 - "Community 33"
Cohesion: 0.29
Nodes (6): ./tsconfig.json, compilerOptions, rootDir, exclude, extends, include

### Community 34 - "Community 34"
Cohesion: 0.33
Nodes (5): collection, compilerOptions, deleteOutDir, $schema, sourceRoot

## Knowledge Gaps
- **104 isolated node(s):** `$schema`, `typescript/no-explicit-any`, `typescript/no-floating-promises`, `node`, `image` (+99 more)
  These have ≤1 connection - possible missing edges. (Counts symbols only; 293 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **10 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `InventoryService` connect `Community 6` to `Community 10`?**
  _High betweenness centrality (0.001) - this node is a cross-community bridge._
- **What connects `$schema`, `typescript/no-explicit-any`, `typescript/no-floating-promises` to the rest of the system?**
  _104 weakly-connected nodes found - possible missing edges._
- **Should `Community 0` be split into smaller, more focused modules?**
  _Cohesion score 0.05214917825537294 - nodes in this community are weakly interconnected._
- **Why does `BookingsService` connect `Community 10` to `Community 9`, `Community 6`?**
  _High betweenness centrality (0.001) - this node is a cross-community bridge._
- **Should `Community 1` be split into smaller, more focused modules?**
  _Cohesion score 0.07407407407407407 - nodes in this community are weakly interconnected._
- **Should `Community 2` be split into smaller, more focused modules?**
  _Cohesion score 0.07784810126582278 - nodes in this community are weakly interconnected._
- **Should `Community 3` be split into smaller, more focused modules?**
  _Cohesion score 0.07263157894736842 - nodes in this community are weakly interconnected._