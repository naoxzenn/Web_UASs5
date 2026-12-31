# Voyage de Bloom — Backend API Contract

**Base URL (Local Dev):** `http://localhost:8000/api/v1`  
**Swagger UI (Non-Production):** `http://localhost:8000/api/docs`  
**API Prefix:** `/api/v1` (configured via `API_PREFIX`)  
**Currency:** `IDR` (monetary fields stored/calculated with 2 decimal places; returned as decimal strings or numbers per Prisma serialization)  
**Timezone:** `UTC` (ISO-8601 timestamps)

---

## 1. Global Request & Response Conventions

### 1.1 Validation (`ValidationPipe`)
- `whitelist: true` — strips unknown properties from request DTOs.
- `forbidNonWhitelisted: true` — rejects unknown properties with `400 Bad Request`.
- `transform: true` with `enableImplicitConversion: true`.

### 1.2 Standard Success Envelope (`ResponseInterceptor`)
All successful responses (unless already shaped with a boolean `success` field) are wrapped in:
```json
{
  "success": true,
  "data": {},
  "timestamp": "2026-12-30T13:55:00.000Z"
}
```

### 1.3 Standard Error Envelope (`GlobalExceptionFilter`)
```json
{
  "success": false,
  "statusCode": 400,
  "error": "BadRequestException",
  "message": "Descriptive error message or array of validation messages",
  "timestamp": "2026-12-30T13:55:00.000Z",
  "path": "/api/v1/bookings"
}
```
Common HTTP status codes:
- `400 Bad Request`: DTO validation error, invalid state transition, or business rule violation.
- `401 Unauthorized`: Missing, invalid, or expired JWT access token / invalid credentials.
- `403 Forbidden`: Insufficient role (`RolesGuard`), ownership mismatch (IDOR protection), or `SUSPENDED` partner/user.
- `404 Not Found`: Resource not found (or hidden for non-owner).
- `409 Conflict`: Duplicate record (`P2002`), concurrent state claim conflict, or inventory lock conflict.
- `429 Too Many Requests`: Global (`100 req / 60s`) or route-specific `@Throttle` limit exceeded.
- `503 Service Unavailable`: External integration unavailable/unconfigured (Xendit, Cloudinary, Turnstile).

### 1.4 Pagination Convention (`PaginationQueryDto`)
- Query parameters: `page` (default `1`, min `1`), `limit` (default `20`, min `1`, max `100`).
- Response `data` shape (`PaginatedResult<T>`):
```json
{
  "items": [],
  "meta": {
    "page": 1,
    "limit": 20,
    "total": 42,
    "totalPages": 3
  }
}
```

---

## 2. Authentication & Role Matrix

- **Global Guards**: `ThrottlerGuard` -> `JwtAuthGuard` -> `RolesGuard`.
- Endpoints marked `@Public()` skip `JwtAuthGuard`.
- All other endpoints require `Authorization: Bearer <accessToken>`.
- Roles (`UserRole`): `CUSTOMER`, `PARTNER`, `ADMIN`.
- **Active Partner Enforcement**: Partner operational routes (`/partners/me/*`, listings, inventory, bookings, finance, refunds, review replies, listing media) require `Partner.status === ACTIVE` and `Partner.verificationStatus !== SUSPENDED` (returns `403 Forbidden` if suspended).

---

## 3. Core Enums & Statuses

- `UserRole`: `CUSTOMER | PARTNER | ADMIN`
- `UserStatus`: `ACTIVE | PENDING_VERIFICATION | SUSPENDED`
- `PartnerStatus`: `ACTIVE | SUSPENDED`
- `PartnerVerificationStatus`: `PENDING | VERIFIED | REJECTED | SUSPENDED`
- `ListingCategory`: `STAY | EXPLORE | MOVE`
- `PublicationStatus`: `DRAFT | PENDING_REVIEW | PUBLISHED | REJECTED | ARCHIVED`
- `ConfirmationType`: `INSTANT | REQUEST`
- `DpType`: `PERCENTAGE | FIXED`
- `BookingStatus`: `PENDING_CONFIRMATION | PENDING_PAYMENT | CONFIRMED | IN_PROGRESS | COMPLETED | REJECTED | EXPIRED | CANCELLATION_REQUESTED | CANCELLED`
- `PaymentStatus`: `UNPAID | DP_PENDING | PARTIALLY_PAID | FULLY_PAID | DP_FAILED | DP_EXPIRED | REFUND_PENDING | PARTIALLY_REFUNDED | REFUNDED`
- `RemainingPaymentStatus`: `NOT_DUE | DUE | REPORTED | VERIFIED | OVERDUE | WAIVED`
- `GatewayPaymentStatus`: `PENDING | PAID | EXPIRED | FAILED | REFUNDED`
- `PaymentSource`: `PLATFORM | PARTNER`
- `RefundStatus`: `PENDING | PROCESSED | FAILED | REJECTED`
- `ReviewStatus`: `PUBLISHED | HIDDEN | FLAGGED`
- `NotificationType`: `BOOKING_CREATED | BOOKING_CONFIRMED | BOOKING_REJECTED | BOOKING_CANCELLED | BOOKING_EXPIRED | BOOKING_PAYMENT_REMINDER | BOOKING_STARTED | BOOKING_COMPLETED | BOOKING_CANCELLATION_REQUESTED | PAYMENT_CONFIRMED | PAYMENT_FAILED | PAYMENT_EXPIRED | PAYMENT_LATE_REFUND_REQUIRED | REMAINING_PAYMENT_REPORTED | REMAINING_PAYMENT_VERIFIED | REFUND_REQUESTED | REFUND_PROCESSED | REFUND_FAILED | REFUND_REJECTED | PARTNER_APPLICATION_SUBMITTED | PARTNER_APPROVED | PARTNER_REJECTED | LISTING_SUBMITTED | LISTING_APPROVED | LISTING_REJECTED | REVIEW_RECEIVED | REVIEW_REPLIED | SYSTEM`

---

## 4. Endpoint Inventory (145 Endpoints)

### 4.1 Root & Health
| Method | Path | Auth | Role | Description |
|---|---|---|---|---|
| `GET` | `/` | Public | - | API root info |
| `GET` | `/health` | Public | - | Application & MySQL database health check |

### 4.2 Auth & Users (`/auth`, `/users`)
| Method | Path | Auth | Role | Description |
|---|---|---|---|---|
| `POST` | `/auth/register` | Public | - | Register customer (`RegisterDto`, optional `turnstileToken`, throttled 10/min) |
| `POST` | `/auth/login` | Public | - | Email/password login (`LoginDto`, optional `turnstileToken`, throttled 10/min) |
| `POST` | `/auth/google` | Public | - | Google ID token sign-in/register (`GoogleAuthDto`, throttled 15/min) |
| `POST` | `/auth/refresh` | Public | - | Rotate refresh token (`RefreshTokenDto`) |
| `POST` | `/auth/logout` | Bearer | Any | Revoke refresh token |
| `POST` | `/auth/verify-email` | Public | - | Verify email address (`VerifyEmailDto`) |
| `POST` | `/auth/forgot-password` | Public | - | Request password reset email (`ForgotPasswordDto`, optional `turnstileToken`, throttled 5/min) |
| `POST` | `/auth/reset-password` | Public | - | Reset password (`ResetPasswordDto`) |
| `GET` | `/users/me` | Bearer | Any | Get current user profile & linked OAuth identities |
| `PATCH` | `/users/me` | Bearer | Any | Update current user profile (`fullName`, `phone`, `avatarUrl`, `preferences`) |

### 4.3 Partners (`/partners`)
| Method | Path | Auth | Role | Description |
|---|---|---|---|---|
| `POST` | `/partners/apply` | Bearer | `CUSTOMER` | Submit partner application |
| `GET` | `/partners/applications/me` | Bearer | `CUSTOMER`, `PARTNER` | List own partner applications |
| `PATCH` | `/partners/applications/:id` | Bearer | `CUSTOMER` | Update & resubmit `REJECTED` application |
| `GET` | `/partners/me` | Bearer | `PARTNER` | Get own partner profile & listing summary |
| `PATCH` | `/partners/me` | Bearer | `PARTNER` (Active) | Update own partner business profile |
| `GET` | `/partners/me/cancellation-policies` | Bearer | `PARTNER` (Active) | List active master cancellation policies |

### 4.4 Partner Listings & Images (`/partners/me/listings`)
| Method | Path | Auth | Role | Description |
|---|---|---|---|---|
| `POST` | `/partners/me/listings` | Bearer | `PARTNER` (Active) | Create listing (`STAY`/`EXPLORE`/`MOVE`, validates active `cancellationPolicyId` & DP >= 10%) |
| `GET` | `/partners/me/listings` | Bearer | `PARTNER` (Active) | List partner own listings |
| `GET` | `/partners/me/listings/:id` | Bearer | `PARTNER` (Active) | Get partner own listing detail |
| `PATCH` | `/partners/me/listings/:id` | Bearer | `PARTNER` (Active) | Update partner own listing |
| `POST` | `/partners/me/listings/:id/submit` | Bearer | `PARTNER` (Active) | Submit listing for admin moderation (`PENDING_REVIEW`) |
| `POST` | `/partners/me/listings/:id/archive` | Bearer | `PARTNER` (Active) | Archive listing |
| `DELETE` | `/partners/me/listings/:id` | Bearer | `PARTNER` (Active) | Delete `DRAFT` listing without bookings, or archive |
| `POST` | `/partners/me/listings/:id/room-types` | Bearer | `PARTNER` (Active) | Add room type (`STAY`) |
| `PATCH` | `/partners/me/listings/:id/room-types/:roomTypeId` | Bearer | `PARTNER` (Active) | Update room type (`STAY`) |
| `POST` | `/partners/me/listings/:id/images` | Bearer | `PARTNER` (Active) | Attach verified Cloudinary image (`AddListingImageDto`) |
| `GET` | `/partners/me/listings/:id/images` | Bearer | `PARTNER` (Active) | List listing images ordered by `sortOrder` |
| `PATCH` | `/partners/me/listings/:id/images/:imageId` | Bearer | `PARTNER` (Active) | Update `altText`, `sortOrder`, or `isPrimary` atomically |
| `DELETE` | `/partners/me/listings/:id/images/:imageId` | Bearer | `PARTNER` (Active) | Delete listing image & unreferenced Cloudinary asset |

### 4.5 Inventory & Availability (`/partners/me/inventory`, `/inventory`, `/admin/inventory`)
| Method | Path | Auth | Role | Description |
|---|---|---|---|---|
| `GET` | `/partners/me/inventory` | Bearer | `PARTNER` (Active) | Partner inventory overview |
| `PUT` | `/partners/me/inventory/room-types/:roomTypeId` | Bearer | `PARTNER` (Active) | Upsert `STAY` room inventory by date range |
| `POST` | `/partners/me/inventory/room-types/:roomTypeId/block` | Bearer | `PARTNER` (Active) | Block room dates |
| `DELETE` | `/partners/me/inventory/room-types/:roomTypeId/block` | Bearer | `PARTNER` (Active) | Unblock room dates |
| `POST` | `/partners/me/inventory/tour-packages/:tourPackageId/schedules` | Bearer | `PARTNER` (Active) | Create recurring tour schedule (`EXPLORE`) |
| `PATCH` | `/partners/me/inventory/tour-schedules/:scheduleId` | Bearer | `PARTNER` (Active) | Update tour schedule |
| `POST` | `/partners/me/inventory/tour-packages/:tourPackageId/departures` | Bearer | `PARTNER` (Active) | Create tour departure quota (`EXPLORE`) |
| `PATCH` | `/partners/me/inventory/tour-departures/:departureId` | Bearer | `PARTNER` (Active) | Update tour departure quota/price/status |
| `PUT` | `/partners/me/inventory/vehicles/:vehicleId` | Bearer | `PARTNER` (Active) | Upsert `MOVE` vehicle availability |
| `POST` | `/partners/me/inventory/vehicles/:vehicleId/block` | Bearer | `PARTNER` (Active) | Block vehicle dates |
| `DELETE` | `/partners/me/inventory/vehicles/:vehicleId/block` | Bearer | `PARTNER` (Active) | Unblock vehicle dates |
| `PATCH` | `/partners/me/inventory/vehicles/:vehicleId/status` | Bearer | `PARTNER` (Active) | Update vehicle status (`ACTIVE`/`MAINTENANCE`/`INACTIVE`) |
| `POST` | `/partners/me/inventory/vehicles/:vehicleId/maintenances` | Bearer | `PARTNER` (Active) | Schedule vehicle maintenance window |
| `GET` | `/partners/me/inventory/vehicles/:vehicleId/maintenances` | Bearer | `PARTNER` (Active) | List vehicle maintenance schedules |
| `DELETE` | `/partners/me/inventory/vehicles/:vehicleId/maintenances/:maintenanceId` | Bearer | `PARTNER` (Active) | Deactivate maintenance schedule |
| `GET` | `/inventory/listings/:listingId/availability` | Public | - | Public availability & pricing check for `PUBLISHED` listing |
| `GET` | `/admin/inventory` | Bearer | `ADMIN` | Monitor inventory across all partners |
| `GET` | `/admin/inventory/listings/:listingId` | Bearer | `ADMIN` | Detailed listing inventory inspection |

### 4.6 Public Discovery & Search (`/discovery`, `/listings`)
| Method | Path | Auth | Role | Description |
|---|---|---|---|---|
| `GET` | `/discovery/search` | Public | - | Search `PUBLISHED` listings (`SearchListingsDto`: keyword, category, location, price, availability, sort, pagination) |
| `GET` | `/discovery/listings/:slug` | Public | - | Public `PUBLISHED` listing detail (slug or UUID, includes `cancellationPolicy` & `reviews` preview) |
| `GET` | `/discovery/featured` | Public | - | Featured `PUBLISHED` listings |
| `GET` | `/discovery/latest` | Public | - | Latest `PUBLISHED` listings |
| `GET` | `/discovery/categories/:category` | Public | - | `PUBLISHED` listings by category (`STAY`/`EXPLORE`/`MOVE`) |
| `GET` | `/discovery/recommendations` | Public | - | Location-based recommendations |
| `GET` | `/discovery/listings/:listingId/reviews` | Public | - | Published reviews for listing (pagination, rating filter, sort) |
| `GET` | `/discovery/listings/:listingId/reviews/summary` | Public | - | Rating summary (`averageRating`, `totalReviews`, 1–5 `distribution`) |
| `GET` | `/listings` | Public | - | Alias for `/discovery/search` |
| `GET` | `/listings/:slugOrId` | Public | - | Alias for `/discovery/listings/:slug` |

### 4.7 Bookings (`/bookings`, `/partners/me/bookings`)
| Method | Path | Auth | Role | Description |
|---|---|---|---|---|
| `POST` | `/bookings` | Bearer | `CUSTOMER` | Create single-listing booking (`INSTANT` -> `PENDING_PAYMENT` + lock inventory; `REQUEST` -> `PENDING_CONFIRMATION`) |
| `GET` | `/bookings/me` | Bearer | `CUSTOMER` | List customer bookings |
| `GET` | `/bookings/:id` | Bearer | `CUSTOMER` | Get customer booking detail (with snapshots & status history) |
| `GET` | `/bookings/:id/payment-summary` | Bearer | `CUSTOMER` | Customer payment summary (DP, paidAmount, remainingAmount) |
| `GET` | `/bookings/:id/payment-history` | Bearer | `CUSTOMER` | Gateway & direct payment history |
| `GET` | `/bookings/:id/remaining-balance` | Bearer | `CUSTOMER` | Remaining balance payable directly to partner |
| `POST` | `/bookings/:id/cancel` | Bearer | `CUSTOMER` | Cancel booking (immediate `CANCELLED` if unpaid DP; `CANCELLATION_REQUESTED` if DP paid) |
| `GET` | `/partners/me/bookings` | Bearer | `PARTNER` (Active) | List partner bookings |
| `GET` | `/partners/me/bookings/:id` | Bearer | `PARTNER` (Active) | Get partner booking detail |
| `GET` | `/partners/me/bookings/:id/payment-summary` | Bearer | `PARTNER` (Active) | Get booking payment summary for partner |
| `POST` | `/partners/me/bookings/:id/accept` | Bearer | `PARTNER` (Active) | Accept `REQUEST` booking & lock inventory atomically |
| `POST` | `/partners/me/bookings/:id/reject` | Bearer | `PARTNER` (Active) | Reject `REQUEST` booking with reason |
| `POST` | `/partners/me/bookings/:id/start` | Bearer | `PARTNER` (Active) | Transition `CONFIRMED` -> `IN_PROGRESS` |
| `POST` | `/partners/me/bookings/:id/complete` | Bearer | `PARTNER` (Active) | Transition `IN_PROGRESS` -> `COMPLETED` |

### 4.8 Payments — Xendit DP (`/payments`)
| Method | Path | Auth | Role | Description |
|---|---|---|---|---|
| `POST` | `/payments/dp` | Bearer | `CUSTOMER` | Create/reuse Xendit Invoice v2 DP payment (`CreateDpPaymentDto`) |
| `GET` | `/payments/booking/:bookingId` | Bearer | `CUSTOMER` | List DP payments for own booking |
| `GET` | `/payments/:id` | Bearer | Any (Owner/Admin) | Get DP payment status |
| `POST` | `/payments/:id/sync` | Bearer | `CUSTOMER`, `ADMIN` | Reconcile DP payment status from Xendit Invoice API (throttled 10/min) |
| `POST` | `/payments/webhooks/xendit` | Public | `x-callback-token` | Xendit Invoice v2 webhook (`PAID`/`SETTLED`/`EXPIRED`/`FAILED`) |

### 4.9 Commissions & Partner Ledger (`/partners/me`)
| Method | Path | Auth | Role | Description |
|---|---|---|---|---|
| `POST` | `/partners/me/bookings/:id/remaining-payment/report` | Bearer | `PARTNER` (Active) | Report direct remaining payment receipt from customer |
| `POST` | `/partners/me/bookings/:id/remaining-payment/verify` | Bearer | `PARTNER` (Active) | Verify reported remaining payment receipt (`REMAINING_CONFIRMED`) |
| `GET` | `/partners/me/finance` | Bearer | `PARTNER` (Active) | Financial summary (`netLedgerBalance`, commission due/settled, direct confirmed) |
| `GET` | `/partners/me/commissions` | Bearer | `PARTNER` (Active) | List partner 10% commission obligations |
| `GET` | `/partners/me/ledger` | Bearer | `PARTNER` (Active) | List partner ledger entries |

### 4.10 Refunds (`/refunds`, `/partners/me/refunds`, `/admin/refunds`)
| Method | Path | Auth | Role | Description |
|---|---|---|---|---|
| `POST` | `/refunds` | Bearer | `CUSTOMER` | Submit refund request (`PLATFORM` or `PARTNER`, throttled 10/min) |
| `GET` | `/refunds/me` | Bearer | `CUSTOMER` | List own refund requests |
| `GET` | `/refunds/:id` | Bearer | `CUSTOMER` | Get own refund detail |
| `GET` | `/partners/me/refunds` | Bearer | `PARTNER` (Active) | List refunds associated with partner bookings |
| `POST` | `/partners/me/refunds/:id/submit-proof` | Bearer | `PARTNER` (Active) | Submit transfer proof for `PARTNER` refund |
| `POST` | `/admin/refunds/:id/process` | Bearer | `ADMIN` | Process `PLATFORM` refund via Xendit `/refunds` or `MANUAL` |
| `POST` | `/admin/refunds/:id/verify-partner-refund` | Bearer | `ADMIN` | Verify partner refund proof & finalize `PARTNER` refund |
| `POST` | `/admin/refunds/:id/reject` | Bearer | `ADMIN` | Reject `PENDING` refund request |
| `POST` | `/admin/refunds/:id/reconcile` | Bearer | `ADMIN` | Reconcile `PENDING` `PLATFORM` refund with Xendit API |
| `POST` | `/admin/refunds/:id/retry` | Bearer | `ADMIN` | Safely retry `FAILED` `PLATFORM` refund with pre-check lookup |
| `POST` | `/payments/webhooks/xendit/refund` | Public | `x-callback-token` | Xendit Refund v3 webhook (`refund.succeeded` / `refund.failed`) |

### 4.11 Reviews & Ratings (`/reviews`, `/partners/me/reviews`, `/admin/reviews`)
| Method | Path | Auth | Role | Description |
|---|---|---|---|---|
| `POST` | `/reviews` | Bearer | `CUSTOMER` | Submit review for `COMPLETED` & paid booking (throttled 10/min) |
| `GET` | `/reviews/me` | Bearer | `CUSTOMER` | List own reviews |
| `GET` | `/reviews/:id` | Bearer | `CUSTOMER` | Get own review detail |
| `PATCH` | `/reviews/:id` | Bearer | `CUSTOMER` | Update own non-hidden review |
| `DELETE` | `/reviews/:id` | Bearer | `CUSTOMER` | Delete own review & recalculate listing rating |
| `GET` | `/partners/me/reviews` | Bearer | `PARTNER` | List reviews on partner listings |
| `GET` | `/partners/me/reviews/:id` | Bearer | `PARTNER` | Get review detail on partner listing |
| `POST` | `/partners/me/reviews/:id/reply` | Bearer | `PARTNER` (Active) | Reply once to published review (throttled 20/min) |
| `PATCH` | `/partners/me/reviews/:id/reply` | Bearer | `PARTNER` (Active) | Update own partner reply |
| `GET` | `/admin/reviews` | Bearer | `ADMIN` | List all reviews across platform |
| `GET` | `/admin/reviews/:id` | Bearer | `ADMIN` | Get full review detail |
| `PATCH` | `/admin/reviews/:id/moderate` | Bearer | `ADMIN` | Moderate review visibility (`PUBLISHED`/`HIDDEN`/`FLAGGED`) with mandatory reason |

### 4.12 Media (`/media`)
| Method | Path | Auth | Role | Description |
|---|---|---|---|---|
| `POST` | `/media/upload-signature` | Bearer | Any (`PARTNER` for listing/partner, throttled 30/min) | Generate signed Cloudinary upload parameters with folder isolation (never returns `apiSecret`) |
| `GET` | `/media/assets` | Bearer | Any (Owner/Admin) | Get Cloudinary asset metadata by `publicId` |
| `DELETE` | `/media/assets` | Bearer | Any (Owner/Admin) | Delete unreferenced Cloudinary asset by `publicId` |
| `POST` | `/media/images` | Bearer | Any (throttled 20/min) | Direct server-side image upload to `voyage-de-bloom/users/{userId}` |
| `DELETE` | `/media/images/:publicId` | Bearer | Any (Owner/Admin) | Delete unreferenced Cloudinary image by `publicId` (ownership verified) |

### 4.13 Notifications (`/notifications`)
| Method | Path | Auth | Role | Description |
|---|---|---|---|---|
| `GET` | `/notifications` | Bearer | Any (Owner) | List own notifications (pagination, filter `type`, `isRead`, includes `unreadCount`) |
| `GET` | `/notifications/unread-count` | Bearer | Any (Owner) | Get unread notification count |
| `GET` | `/notifications/:id` | Bearer | Any (Owner) | Get own notification detail |
| `PATCH` | `/notifications/read-all` | Bearer | Any (Owner) | Mark all own notifications as read |
| `PATCH` | `/notifications/:id/read` | Bearer | Any (Owner) | Mark single notification as read |
| `DELETE` | `/notifications/:id` | Bearer | Any (Owner) | Delete single own notification |
| `DELETE` | `/notifications` | Bearer | Any (Owner) | Delete all own notifications |

### 4.14 Admin Operations (`/admin`)
| Method | Path | Auth | Role | Description |
|---|---|---|---|---|
| `GET` | `/admin/dashboard` | Bearer | `ADMIN` | Platform operational & financial KPIs |
| `GET` | `/admin/users` | Bearer | `ADMIN` | List all users |
| `PATCH` | `/admin/users/:id/status` | Bearer | `ADMIN` | Update user status/role (syncs `Partner.status = SUSPENDED` if user suspended) |
| `GET` | `/admin/partner-applications` | Bearer | `ADMIN` | List partner applications |
| `GET` | `/admin/partner-applications/:id` | Bearer | `ADMIN` | Get partner application detail |
| `POST` | `/admin/partner-applications/:id/review` | Bearer | `ADMIN` | Approve/reject partner application |
| `PATCH` | `/admin/partners/:partnerId/suspend` | Bearer | `ADMIN` | Suspend partner with mandatory reason |
| `PATCH` | `/admin/partners/:partnerId/reactivate` | Bearer | `ADMIN` | Reactivate suspended partner |
| `GET` | `/admin/listings` | Bearer | `ADMIN` | List all listings with filters |
| `GET` | `/admin/listings/:id` | Bearer | `ADMIN` | Get listing detail |
| `PATCH` | `/admin/listings/:id/moderate` | Bearer | `ADMIN` | Moderate listing (`PUBLISHED`/`REJECTED`/`ARCHIVED`) & `isFeatured` |
| `GET` | `/admin/bookings` | Bearer | `ADMIN` | Monitor all bookings |
| `GET` | `/admin/bookings/:id` | Bearer | `ADMIN` | Get booking detail |
| `POST` | `/admin/bookings/expire-overdue` | Bearer | `ADMIN` | Manually trigger overdue booking expiration |
| `GET` | `/admin/payments` | Bearer | `ADMIN` | Monitor all DP gateway payments |
| `GET` | `/admin/commissions` | Bearer | `ADMIN` | Monitor partner commissions |
| `POST` | `/admin/commissions/:id/settle` | Bearer | `ADMIN` | Record manual settlement of `DUE` commission |
| `GET` | `/admin/partner-ledger` | Bearer | `ADMIN` | Inspect partner ledger entries |
| `GET` | `/admin/partner-payment-confirmations` | Bearer | `ADMIN` | Inspect partner remaining payment confirmations |
| `GET` | `/admin/refunds` | Bearer | `ADMIN` | Monitor all refunds |
| `GET` | `/admin/settlements` | Bearer | `ADMIN` | Inspect commission settlements |
| `GET` | `/admin/audit-logs` | Bearer | `ADMIN` | Inspect system audit logs |
| `POST` | `/admin/cancellation-policies` | Bearer | `ADMIN` | Create master cancellation policy |
| `GET` | `/admin/cancellation-policies` | Bearer | `ADMIN` | List cancellation policies (search `q`, filter `isActive`) |
| `GET` | `/admin/cancellation-policies/:id` | Bearer | `ADMIN` | Get cancellation policy detail |
| `PATCH` | `/admin/cancellation-policies/:id` | Bearer | `ADMIN` | Update master cancellation policy |
| `PATCH` | `/admin/cancellation-policies/:id/status` | Bearer | `ADMIN` | Activate/deactivate cancellation policy |

---

## 5. Frontend Integration Notes (Nuxt 4)
1. **Response Unwrapping**: Every JSON response from `/api/v1/*` has `{ success: true, data, timestamp }` on 2xx or `{ success: false, statusCode, error, message, timestamp, path }` on error.
2. **Token Lifecycle**: Store `accessToken` in memory/cookie as appropriate and refresh via `POST /auth/refresh` on `401`. Never send expired refresh tokens twice (reuse detection revokes all sessions).
3. **Turnstile Rollout**: `RegisterDto`, `LoginDto`, and `ForgotPasswordDto` already accept optional `turnstileToken`. Once the Nuxt 4 widget is integrated, enable `TURNSTILE_ENFORCE=true` on the backend.
4. **Cloudinary Signed Upload Flow**:
   - Step 1: Call `POST /media/upload-signature` (`context: 'LISTING'`, `listingId`) -> receives `{ signature, timestamp, folder, cloudName, apiKey, allowedFormats, maxFileSizeBytes }`.
   - Step 2: Upload directly to `https://api.cloudinary.com/v1_1/{cloudName}/image/upload` from frontend.
   - Step 3: Attach to listing via `POST /partners/me/listings/:id/images` with `{ publicId, url, altText, sortOrder, isPrimary }`.
5. **DP Payment & Remaining Balance**: Platform only processes DP via Xendit (`POST /payments/dp` -> redirect to `invoiceUrl`). Remaining balance is paid directly to the partner and confirmed by the partner via `POST /partners/me/bookings/:id/remaining-payment/report` + `verify`.
