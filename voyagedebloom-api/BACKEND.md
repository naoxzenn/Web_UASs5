# VOYAGE DE BLOOM — BACKEND SPECIFICATION

> Dokumen ini adalah ringkasan teknis untuk AI coding assistant yang mengerjakan backend.
> Sumber: FRS v1.0 + Database Design v1.2 + Business Rules Revision 1.3 (final, menggantikan
> semua angka/aturan v1.0 yang bertentangan). Semua aturan bisnis sudah dirangkum di sini.

---

## 1. Tech Stack

| Layer | Teknologi |
|---|---|
| Framework | NestJS |
| API Style | REST, base URL `/api/v1` |
| Database | PostgreSQL |
| ORM | Prisma |
| Primary Key | UUID |
| Timestamp | `timestamptz` |
| Monetary value | `BIGINT`, satuan rupiah (bukan float) |
| Auth | JWT + Refresh Token (refresh token disimpan sebagai hash) |
| Password Hashing | Argon2 |
| Cache / Queue | Redis + BullMQ |
| Payment Gateway | Midtrans (DP only — lihat Section 4) |
| Architecture | Modular Monolith, modul terpisah per domain bisnis |
| Image Storage | Cloudinary / S3 |
| Deployment | Docker, Vercel + VPS/Cloud |

## 2. Final Business Decisions (Revision 1.3 — mengikat, jangan diubah tanpa konfirmasi user)

| Parameter | Keputusan Final |
|---|---|
| Booking model | Single-listing (satu booking = satu listing = satu partner) |
| Provider model | Multi-provider |
| Booking confirmation | Hybrid (Instant + Request) |
| Payment model | DP via platform, pelunasan langsung ke partner |
| Platform commission | **10%, percentage-based** |
| Settlement | Internal ledger (BUKAN escrow — platform tidak menampung dana penuh) |
| Partner response deadline | 12 jam |
| DP payment deadline (request booking, setelah accept) | 2 jam |
| Instant booking payment deadline | 30 menit |
| Availability lock | Tidak dikunci selama menunggu partner respons |
| Review | Hanya setelah booking COMPLETED |
| Listing moderation | Wajib sebelum publikasi |

## 3. Commission Rules (10%, Percentage-Based)

```
Platform Commission = Commissionable Amount × 10%
Partner Net = Commissionable Amount - Platform Commission
```

- Commissionable amount = nilai layanan setelah diskon, sebelum biaya pembayaran eksternal.
- Komisi dihitung **satu kali per booking**, bukan per pembayaran.
- Rate disimpan sebagai **snapshot** di `bookings.commission_rate_snapshot` saat booking dibuat.
  Perubahan rate di masa depan TIDAK mengubah booking lama.
- Komisi tercatat sebagai **kewajiban partner ke platform** (ledger), bukan otomatis jadi kas
  platform — karena platform hanya menerima DP, bukan full payment.
- Refund dapat menghasilkan penyesuaian komisi (lihat Section 6).

### ⚠️ Known Limitation — WAJIB divalidasi di level listing

Karena DP per listing (`dp_type`/`dp_value`) bisa diset bebas oleh partner, sementara komisi
tetap flat 10% dari commissionable amount, ada risiko **DP yang diterima platform lebih kecil
dari komisi yang menjadi hak platform** (contoh: DP diset 5%, komisi 10% → platform cuma pegang
separuh dari haknya, dan sisanya tidak bisa ditagih karena pelunasan terjadi di luar sistem).

**Default v1 (implementasikan sebagai validasi saat partner membuat/mengubah listing):**
`dp_value` (dalam bentuk persentase dari total harga) **tidak boleh lebih kecil dari commission
rate (10%)**. Jika partner input DP di bawah itu, tolak dengan pesan validasi. Ini memastikan
komisi platform selalu bisa dipenuhi dari DP yang masuk ke platform.

Jika user (pemilik produk) mengonfirmasi aturan berbeda, update bagian ini — jangan asumsikan
sendiri skema penagihan lain tanpa konfirmasi.

## 4. Payment Model

### 4.1 DP (Down Payment)
- Dibayar via Midtrans, diverifikasi lewat webhook resmi (`POST /payments/webhooks/midtrans`).
- Webhook **wajib** validasi signature — tidak boleh mempercayai status dari frontend.
- Webhook **harus idempotent** (gunakan `gateway_transaction_id` sebagai idempotency key, catat
  di `payment_webhook_logs`).
- Pembayaran gagal TIDAK BOLEH mengubah booking jadi `CONFIRMED`.
- `dp_type`: percentage atau fixed amount, per listing.

### 4.2 Pelunasan (Remaining Payment) — PENTING, beda total dari DP
- **Dibayar customer LANGSUNG ke partner**, di luar platform/gateway.
- Platform **tidak memproses** transaksi ini lewat Midtrans sama sekali.
- Partner melaporkan penerimaan via `POST /partners/me/bookings/:id/remaining-payment/report`
  (dengan `proof_url`), lalu memverifikasi sendiri lewat endpoint verify.
- Status tidak boleh jadi `VERIFIED`/`FULLY_PAID` hanya dari klaim customer — harus ada laporan
  dan verifikasi dari partner.
- Table terkait: `partner_payment_confirmations` (lihat Section 7).

### 4.3 Dua Status Terpisah (jangan digabung dalam satu field/enum)

**Payment Status** (DP, via platform):
`UNPAID · DP_PENDING · PARTIALLY_PAID · FULLY_PAID · DP_FAILED · DP_EXPIRED · REFUND_PENDING · PARTIALLY_REFUNDED · REFUNDED`

**Remaining Payment Status** (pelunasan, ke partner):
`NOT_DUE · DUE · REPORTED · VERIFIED · OVERDUE · WAIVED`

**Booking Status** (independen dari dua di atas):
`PENDING_CONFIRMATION · PENDING_PAYMENT · CONFIRMED · IN_PROGRESS · COMPLETED · REJECTED · EXPIRED · CANCELLATION_REQUESTED · CANCELLED`

## 5. Booking Confirmation (Hybrid)

**Instant Booking:**
1. Cek availability → lock kapasitas sementara.
2. Customer bayar DP (deadline 30 menit).
3. DP valid → `CONFIRMED`. Timeout → lepas reservasi sementara.

**Request Booking:**
1. Customer kirim request → availability **tidak dikunci**.
2. Partner accept/reject dalam 12 jam (timeout = request berakhir otomatis).
3. Jika accept → deadline bayar DP 2 jam → booking `CONFIRMED` setelah DP valid.
4. Jika reject → booking closed, tidak ada kewajiban pembayaran.

Listing dengan availability yang belum real-time **tidak boleh** diperlakukan sebagai instant
booking (cegah overbooking).

## 6. Refund Rules

Refund dibedakan berdasarkan sumber dana:

| Jenis | Diproses oleh | Catatan |
|---|---|---|
| Refund DP | Platform (via Midtrans refund API jika didukung) | `payment_source = PLATFORM` |
| Refund Pelunasan | Partner (tanggung jawab partner) | `payment_source = PARTNER`, partner lapor bukti ke sistem |

- Refund punya `refund_responsible_party` (`PLATFORM`/`PARTNER`) terpisah dari `payment_source`.
- Mendukung full refund, partial refund, no refund — berdasarkan `cancellation_policies`.
- Refund tidak menghapus histori pembayaran.
- Refund dapat memicu penyesuaian komisi — harus tercatat sebagai ledger entry baru (`ADJUSTED`),
  bukan menimpa nilai komisi lama.

## 7. Database — Perubahan Wajib dari Draft v1.0

Field/tabel tambahan dari Revision 1.3 (gabungkan dengan skema dasar v1.0):

**`bookings`** — tambahkan field:
`commission_rate_snapshot, commission_base_amount, commission_amount, partner_net_amount, dp_amount, paid_amount, remaining_amount, remaining_due_at, remaining_payment_status`

**`payments`** — HANYA mencatat transaksi yang lewat platform (DP). Jangan dicampur dengan
pelunasan.

**`partner_payment_confirmations`** (tabel baru):
`id, booking_id, partner_id, amount, payment_method, payment_reference, reported_at, verified_at, verified_by, status, notes, proof_url, created_at`

**`commissions`**:
`id, booking_id, partner_id, commission_rate_snapshot, commission_base_amount, commission_amount, status, created_at`
Status: `PENDING · DUE · SETTLED · ADJUSTED · WAIVED`

**`partner_ledger_entries`** (tabel baru, double-entry style):
`id, partner_id, booking_id, entry_type, reference_type, reference_id, debit_amount, credit_amount, description, created_at`
Setiap perubahan hak/kewajiban partner (DP masuk, komisi, refund) wajib jadi satu entry di sini.

**`refunds`** — tambahkan: `payment_source` (`PLATFORM`/`PARTNER`), `refund_responsible_party` (`PLATFORM`/`PARTNER`), `proof_url`.

Tabel lain (users, partners, service_listings, hotel/tour/transport_details, availability_slots,
booking_items, reviews, notifications, audit_logs, dll) mengikuti rancangan dasar v1.0 — lihat
draft asli jika AI coding butuh field lengkap di luar yang diupdate di atas.

### Constraint penting
- Email unique, slug listing unique, booking code unique, payment reference unique.
- Nominal uang & kapasitas tidak boleh negatif.
- Relasi keuangan **tidak boleh di-cascade-delete**.
- Snapshot harga & commission rate wajib disimpan saat booking dibuat — jangan recalculate dari
  harga/rate terkini saat menampilkan data lama.

## 8. API Endpoints Tambahan (di luar CRUD dasar)

**Customer:**
`GET /bookings/:id/payment-summary`
`GET /bookings/:id/payment-history`
`GET /bookings/:id/remaining-balance`

**Partner:**
`GET /partners/me/bookings/:id/payment-summary`
`POST /partners/me/bookings/:id/remaining-payment/report`
`POST /partners/me/bookings/:id/remaining-payment/verify`
`GET /partners/me/finance`
`GET /partners/me/commissions`
`GET /partners/me/ledger`

**Admin:**
`GET /admin/commissions`
`GET /admin/partner-ledger`
`GET /admin/partner-payment-confirmations`
`GET /admin/refunds`
`GET /admin/settlements`

**Payment Gateway:**
`POST /payments/webhooks/midtrans` — hanya untuk transaksi DP via platform. Pelunasan TIDAK
lewat endpoint ini.

## 9. Security & Transaction Integrity (wajib)

- RBAC + permission guard di semua endpoint role-specific.
- Database transaction untuk semua operasi keuangan (commission, ledger, booking status).
- Cegah pembayaran ganda & overbooking (row lock / optimistic locking pada availability).
- Webhook harus tervalidasi signature + idempotent.
- Rate limiting pada endpoint sensitif (auth, payment).
- Jangan mempercayai harga/komisi dari request body — selalu hitung ulang di backend dari data
  listing & commission rate yang berlaku saat itu.
- Audit log wajib untuk operasi admin & keuangan (`audit_logs` table).

## 10. Prinsip Implementasi (dari dokumen asli, jangan dilanggar)

1. Jangan mencampur business logic dengan presentation layer.
2. Jangan taruh seluruh backend dalam satu modul besar — pisah per domain (Auth, Bookings,
   Payments, Commissions, dll).
3. Jangan percaya perhitungan harga/komisi dari frontend.
4. Jangan ubah histori transaksi secara langsung — selalu tambah entry baru (event-sourced style
   untuk ledger & status history).
5. Jangan proses webhook tanpa validasi.
6. Booking tidak boleh dianggap `CONFIRMED` hanya karena customer menekan tombol bayar — harus
   menunggu konfirmasi gateway.
7. Jangan asumsikan semua listing (hotel/tour/rental) punya model availability yang sama.
