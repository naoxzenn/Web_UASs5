# VOYAGE DE BLOOM — FRONTEND SPECIFICATION

> Dokumen ini adalah ringkasan teknis untuk AI coding assistant yang mengerjakan frontend.
> Sumber: FRS v1.0 + Business Rules Revision 1.3 (final). Semua aturan bisnis yang relevan
> dengan tampilan sudah dirangkum di sini — tidak perlu membaca ulang dokumen aslinya.

---

## 1. Tech Stack

| Layer | Teknologi |
|---|---|
| Framework | Nuxt 4 |
| UI Library | Vue 3 (Composition API) |
| Language | TypeScript |
| Styling | Tailwind CSS |
| UI Components | Nuxt UI |
| State Management | Pinia |
| Maps | Google Maps |
| CAPTCHA | Cloudflare Turnstile |
| Deployment | Vercel |
| Mode | Responsive Web App + PWA |

## 2. Role & Navigasi

Empat role: **Guest, Customer, Partner, Admin** (Super Admin = Admin + hak tambahan).

### Guest (publik, tanpa login)
`Home · Hotels · Tours & Travel · Transportation Rental · About · Help · Login/Register`

### Customer
`Dashboard · Explore · My Bookings · Wishlist · Notifications · Profile · Settings`

### Partner
`Dashboard · My Services · Bookings · Availability · Finance · Reviews · Business Profile · Settings`

### Admin
`Dashboard · Users · Partners · Service Listings · Bookings · Transactions · Commissions · Refunds · Reviews · Content Management · Reports · Settings`

Guest bisa browsing tanpa akun. Login wajib hanya saat akan booking.

## 3. Sitemap / Routing

```text
/                           Home
/hotels                     Search hotel
/hotels/:slug                Detail hotel
/tours                      Search tour
/tours/:slug                 Detail tour
/rentals                    Search rental transportasi
/rentals/:slug                Detail rental
/partners/:slug              Partner profile (publik)
/about, /help

/auth/login, /auth/register, /auth/forgot-password, /auth/reset-password

/dashboard                  Customer overview
/dashboard/bookings         My Bookings (list + detail)
/dashboard/wishlist
/dashboard/notifications
/dashboard/reviews
/dashboard/profile

/partner                    Partner overview
/partner/services           List + create + edit
/partner/availability
/partner/bookings           Booking requests masuk
/partner/finance            Ledger, komisi, status pelunasan
/partner/reviews
/partner/profile

/admin                      Overview
/admin/users
/admin/partners             Verifikasi
/admin/listings             Moderasi
/admin/bookings
/admin/transactions
/admin/commissions
/admin/refunds
/admin/content
/admin/settings
```

## 4. Booking Flow (UI Perspective)

```text
Pilih layanan → pilih jadwal → isi data booking → ringkasan harga
   → submit (Instant atau Request, tergantung listing.booking_type)

Jika Request Booking:
   Tampilkan status "Menunggu konfirmasi partner" (maks 12 jam)
   → tidak ada tombol bayar sebelum partner accept
   → jika partner reject / timeout → tampilkan alasan, booking closed

Jika Instant Booking / setelah partner accept:
   Tampilkan tombol "Bayar DP" dengan countdown deadline
   (Instant: 30 menit · Request yang di-accept: 2 jam)
   → redirect ke payment gateway (Midtrans Snap)
   → polling/callback status pembayaran

Setelah DP valid → booking CONFIRMED
   Tampilkan ringkasan: DP terbayar, sisa tagihan, due date pelunasan
   PENTING: sisa tagihan dibayar customer LANGSUNG ke partner,
   BUKAN melalui platform. UI harus menampilkan ini dengan jelas
   (instruksi pembayaran manual dari partner: rekening/metode yang partner tentukan),
   bukan tombol "Bayar" ke payment gateway platform.

Setelah layanan selesai → booking COMPLETED → tombol submit review muncul
```

**Jangan pernah menghitung ulang harga, DP, atau komisi di frontend.** Semua nominal
(`total_amount`, `dp_amount`, `remaining_amount`, dst) harus diambil langsung dari response API,
bukan dikalkulasi ulang di client.

## 5. Status yang Harus Ditampilkan ke User

Tiga status terpisah per booking — jangan digabung jadi satu badge:

### Booking Status
`PENDING_CONFIRMATION · PENDING_PAYMENT · CONFIRMED · IN_PROGRESS · COMPLETED · REJECTED · EXPIRED · CANCELLATION_REQUESTED · CANCELLED`

### Payment Status (status DP/pembayaran via platform)
`UNPAID · DP_PENDING · PARTIALLY_PAID · FULLY_PAID · DP_FAILED · DP_EXPIRED · REFUND_PENDING · PARTIALLY_REFUNDED · REFUNDED`

### Remaining Payment Status (status pelunasan langsung ke partner — khusus customer & partner view)
`NOT_DUE · DUE · REPORTED · VERIFIED · OVERDUE · WAIVED`

**Catatan UI penting:** `FULLY_PAID` hanya boleh muncul setelah partner memverifikasi pelunasan
(`VERIFIED`), bukan hanya karena customer mengklaim sudah bayar (`REPORTED`). Tampilkan state
"Menunggu verifikasi partner" selama status masih `REPORTED`.

## 6. Halaman Partner — Finance & Ledger

Partner dashboard finance harus menampilkan minimal:

- Gross booking amount per transaksi
- Komisi platform (snapshot rate saat booking dibuat — bukan rate saat ini)
- Net entitlement partner
- Status pelunasan yang perlu dilaporkan (tombol "Laporkan pelunasan diterima" → upload bukti)
- Ledger entry (debit/kredit) sebagai riwayat, bukan saldo bank

## 7. Search & Filter (Public)

Filter: lokasi, tanggal, harga (min/max), kategori, kapasitas. Sort: harga, popularitas, rating.
Tiga kategori punya field detail berbeda — hotel (star rating, tipe kamar), tour (durasi,
itinerary, kapasitas peserta), rental (jenis kendaraan, dengan/tanpa supir) — pastikan komponen
kartu hasil pencarian punya varian per kategori, bukan satu kartu generik.

## 8. Known Constraints untuk Coding Agent

- Jangan asumsikan ada tombol "bayar pelunasan" yang redirect ke payment gateway — sesuai
  keputusan final, pelunasan sepenuhnya di luar platform.
- Webhook Midtrans hanya berlaku untuk DP, bukan pelunasan — jangan membuat flow UI yang
  menunggu webhook untuk status pelunasan; itu di-update manual oleh partner.
- Availability tidak dikunci selama menunggu partner merespons (request booking) — UI boleh
  menampilkan slot tersebut tetap "available" ke user lain sampai ada yang accepted.
