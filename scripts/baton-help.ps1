# baton_help - short step-by-step tutorial, printed in the terminal.
$ErrorActionPreference = 'Continue'

$help = @'
BATON - mulai dari terminal, langkah demi langkah

SYARAT (cek dulu sebelum mulai)
  [ ] Windows 10 / 11
  [ ] Node.js 20+          cek: node --version
  [ ] Git                  cek: git --version        (untuk update/rollback)
  [ ] cloudflared          cek: cloudflared --version (untuk URL publik)
  [ ] Opsional: Chrome (browser_*), ripgrep (code_search), Poppler (PDF)
  [ ] Opsional: domain Cloudflare untuk URL publik yang tetap

LANGKAH 1 - Setup (sekali saja)
  Dari folder repo ini:
    powershell -ExecutionPolicy Bypass -File scripts\baton-setup.ps1
  Atau, kalau terminal ini sudah punya perintah baton_*:
    baton_setup
  Setup akan: cek syarat, membuat .env + token, memasang npm, dan memasang
  perintah baton_* ke PATH. Setelah itu tutup terminal, buka terminal baru.

  URL publik tetap (opsional, disarankan):
    cloudflared tunnel login
    powershell -ExecutionPolicy Bypass -File scripts\setup-tunnel.ps1 -Hostname <domainmu>
    baton_autostart

LANGKAH 2 - Nyalakan
    baton
  Baton jalan di latar belakang TANPA jendela terminal. Terminal boleh ditutup.
  Saat laptop mati, Baton ikut mati dan TIDAK menyala sendiri, kecuali kamu
  pernah menjalankan baton_autostart.

LANGKAH 3 - Hubungkan ke AI
    baton_connect
  Tempel URL yang muncul sebagai custom connector / MCP server di Gemini,
  Claude, atau ChatGPT. Nama connector: Baton.
  Setelah menambah tool atau mengubah .env, mulai chat baru.

PERINTAH HARIAN
    baton            nyalakan (hidden, tanpa jendela)
    baton_end        matikan total + matikan autostart
    baton_health     cek lokal, publik, proses, jumlah tools
    baton_connect    tampilkan URL connector (-Copy menyalin URL publik)
    baton_refresh    restart server
    baton_status     status detail (tunnel, DNS, log terakhir)
    baton_logs       potongan log server / tunnel / watchdog
    baton_tools      daftar tool yang terdaftar
    baton_grill      daftar sesi grill (-ClearExpired untuk yang kedaluwarsa)
    baton_help       panduan ini

AUTOSTART
    baton_autostart       nyala otomatis tiap login Windows (hidden)
    baton_autostart -Off  matikan autostart (sesi yang sedang jalan tetap jalan)
    baton_stop            pause sementara (server menjawab 503)
    baton_resume          lepas pause tanpa restart

GRILL (tanya jawab terstruktur)
  Claude / ChatGPT : memakai pilihan interaktif bawaan mereka
                     (Claude: ask_user_input_v0; ChatGPT: radio/checkbox/slider).
  Gemini           : memakai form web di tab baru; setelah dikirim, tab form
                     menutup sendiri dan kembali ke chat yang memintanya.
  Semua jawaban tersimpan di server (logs\grill-sessions), bukan di folder proyek.

UPDATE
    baton_update          cek update (tidak mengubah apa pun)
    baton_update -Apply   pasang update + test + restart, rollback otomatis bila gagal
    baton_rollback        kembali ke versi terakhir yang baik

Catatan: token di .env adalah kunci akses ke PC kamu. Jangan dibagikan.
'@
Write-Host $help
