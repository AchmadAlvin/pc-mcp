# baton_help - short step-by-step tutorial, printed in the terminal.
$ErrorActionPreference = 'Continue'

$help = @'
BATON - mulai dari terminal, langkah demi langkah

SYARAT (harus terpenuhi sebelum mulai)
  [ ] Windows 10 / 11
  [ ] Node.js 20 atau lebih baru   -> cek: node --version
  [ ] Git                          -> cek: git --version
  [ ] cloudflared (untuk tunnel)   -> cek: cloudflared --version
  [ ] Opsional: ripgrep (pencarian kode lebih cepat), Chrome (browser_*)
  [ ] Opsional: akun + domain Cloudflare (hanya untuk URL publik yang tetap)

LANGKAH 1 - Pasang perintah terminal (sekali saja)
  Dari folder repo ini, jalankan:
    powershell -ExecutionPolicy Bypass -File scripts\install-terminal-commands.ps1
  Lalu tutup terminal, buka lagi. Perintahnya: baton, baton_health, baton_refresh,
  baton_autostart, baton_stop, baton_help.

LANGKAH 2 - Konfigurasi (sekali saja)
  1. Siapkan token rahasia (simpan baik-baik, jangan dibagikan):
       node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
  2. Buat file .env (atau jalankan scripts\setup.ps1 -Root "<folder proyek>"):
       MCP_TOKEN=<token di atas>
       MCP_MODE=standard        (restricted=aman baca saja, standard, unrestricted)
       MCP_ROOT=<folder proyek yang boleh diakses AI>
       PUBLIC_HOST=<domainmu>   (kosongkan bila hanya lokal)
  3. URL tetap (opsional, disarankan): dari folder repo jalankan
       powershell -ExecutionPolicy Bypass -File scripts\setup-tunnel.ps1 -Hostname <domainmu>

LANGKAH 3 - Pakai
  baton            nyalakan Baton (tanpa membuka jendela terminal baru)
  baton_connect    tampilkan URL MCP untuk ditempel ke AI (-Copy untuk menyalin)
  baton_health     cek sehat/tidak (lokal, publik, task, jumlah tools)
  baton_refresh    restart server
  baton_autostart  nyala otomatis tiap login Windows (tanpa jendela)
  baton_stop       pause (server menjawab 503); baton_stop -Hard = matikan total
  baton_resume     lepas pause tanpa restart
  baton_status     status detail (tunnel/DNS + log terakhir)
  baton_logs       lihat potongan log watchdog/server/tunnel
  baton_tools      daftar tools yang sedang terdaftar
  baton_grill      daftar sesi grill (dan -ClearExpired untuk yang lewat)
  baton_update     cek update aman (tambah -Apply untuk memasang)
  baton_rollback   kembali ke versi terakhir yang baik
  baton_help       panduan ini

LANGKAH 4 - Hubungkan ke AI
  Jalankan baton_connect untuk menampilkan URL-nya, lalu di Gemini / Claude / ChatGPT
  tambahkan custom connector / MCP dengan URL tersebut. Nama connector: Baton.
  Setelah mengubah .env atau menambah tools, mulai chat baru karena klien bisa
  menyimpan daftar tool lama.

Catatan: token adalah kunci akses ke PC kamu. Jangan kirim ke siapa pun.
'@
Write-Host $help
