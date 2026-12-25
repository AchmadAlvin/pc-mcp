# baton_help - short step-by-step tutorial, printed in the terminal.
$ErrorActionPreference = 'Continue'
. (Join-Path $PSScriptRoot 'baton-common.ps1')
$askState = Get-BatonAskStateText

$help = @'
BATON - panduan singkat dari terminal

SYARAT (cek dulu sebelum mulai)
  Wajib   : Windows 10/11, Node.js 20+ (node --version), npm
  Opsional: Git (baton_update / baton_rollback)
            cloudflared (URL publik)            winget install Cloudflare.cloudflared
            Chrome (browser_*)                  winget install Google.Chrome
            ripgrep (code_search cepat)         winget install BurntSushi.ripgrep.MSVC
            Poppler (pdf_text)                  winget install oschwartz10612.Poppler
  Opsional: domain Cloudflare untuk URL publik yang tetap
  Cek otomatis + praktik konfigurasi: baton_setup

LANGKAH 1 - Setup (sekali saja, dipandu interaktif)
    baton_setup
  Di dalamnya kamu dibimbing langkah demi langkah sekaligus praktik:
    0. cek prasyarat (Node 20+, npm, Git, cloudflared, ...)
    1. pilih folder sandbox, mode akses, port, akses publik, token  -> .env
    2. pasang dependensi npm
    3. pasang perintah baton_* ke PATH
    4. login + buat tunnel bernama bila memilih URL tetap
    5. langsung coba nyalakan dan cek sehat
  Setelah selesai: tutup terminal, buka terminal BARU.
  Nilai bisa juga diberikan lewat flag, contoh:
    baton_setup -Root "C:\Users\You\Documents\Projects" -Mode standard
    baton_setup -PublicHost "mcp.domainmu.com" -Tunnel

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

DAFTAR PERINTAH / SINTAKS
  Dua cara penulisan yang setara: `baton <perintah>` atau `baton_<perintah>`.
    baton                    nyalakan (hidden, tanpa jendela)
    baton version            versi terpasang + status singkat
    baton help               panduan ini
    baton setup              setup awal dipandu (prasyarat + praktik konfigurasi)
    baton connect            cetak URL connector (-Copy menyalin URL publik)
    baton health             cek lokal, publik, autostart, proses, jumlah tools
    baton refresh            restart server
    baton end                matikan total + matikan autostart
    baton autostart          nyala otomatis tiap login Windows (hidden)
    baton autostart off      matikan autostart (yang sedang jalan tetap jalan)
    baton rasah takon        AI tidak bertanya lagi soal Baton; langsung pakai
    baton takon              kembalikan: AI bertanya dulu sebelum memakai Baton
    baton stop               pause sementara (server menjawab 503)
    baton stop hard          hentikan proses, setelan autostart dipertahankan
    baton resume             lepas pause tanpa restart
    baton status             status detail (tunnel, DNS, log terakhir)
    baton logs               potongan log server / tunnel / watchdog
    baton tools              daftar tool MCP yang terdaftar (+ katalog perintah lite)
    baton grill              daftar sesi grill (tambah -ClearExpired untuk hapus)
    baton cli list           daftar aplikasi CLI eksternal yang terdaftar (khusus pemilik)
    baton cli add <nama>     pasang CLI eksternal ke venv terisolasi (mis. baton cli add gimp)
    baton cli register <nama> --exe <path>   daftarkan aplikasi CLI yang sudah ada
    baton cli remove <nama> [--purge]        hapus alias CLI (--purge hapus venv)
    baton cli doctor         cek apakah executable CLI terdaftar masih ada
    baton update             cek update (tidak mengubah apa pun)
    baton update -Apply      pasang update + test + restart, rollback bila gagal
    baton rollback           kembali ke versi terakhir yang baik
  Bentuk lengkap juga tersedia: baton_version, baton_help, baton_end, dst.
  Belum dikonfigurasi? Perintah apa pun akan mengarahkanmu ke baton_setup.

TAKON (apakah AI boleh bertanya dulu)
  Default: takon. AI boleh bertanya sekali sebelum memakai Baton.
    baton rasah takon      AI tidak bertanya lagi; langsung memakai Baton
    baton takon            kembali ke default: AI bertanya dulu
  Status sekarang: __TAKON_STATE__
  Berlaku untuk chat BARU: instruksi MCP dibaca saat chat dimulai.

MODE TOOL RINGKAS (LITE - default)
  MCP tools/list hanya menampilkan 2 tool kecil: baton dan grill_ask (grill_ask hanya jika
  akses write aktif). Semua kemampuan lain (help, grill_submit, grill_result, remote browser,
  browser, file, git, shell, dll.) tetap tersedia sebagai perintah di dalam
  baton({command:"<nama>", args:{...}}); AI memanggil baton({command:"help"}) dulu untuk
  melihat daftar perintah dan skema argumennya. Di mode restricted hanya baton yang tampil.
  Untuk kembali ke daftar 46 tool lama, set MCP_TOOL_MODE=full di .env lalu jalankan:
  baton refresh.

NOTIFIKASI DESKTOP (notify_done)
  Sebelum balasan akhir, AI memanggil notify_done (di mode lite lewat baton) agar muncul
  notifikasi desktop berisi ikon AI, nama percakapan, status, dan ringkasan kerja.
  Windows: toast bawaan lewat PowerShell, tanpa pasang apa pun.
  Linux  : notify-send (libnotify); Arch: sudo pacman -S --needed libnotify.
  Matikan: MCP_NOTIFY=0 di .env lalu jalankan baton refresh.

GRILL (tanya jawab terstruktur)
  Claude / ChatGPT : memakai pilihan interaktif bawaan mereka
                     (Claude: ask_user_input_v0; ChatGPT: radio/checkbox/slider).
  Gemini           : memakai form web di tab baru; setelah dikirim, tab form
                     menutup sendiri dan kembali ke chat yang memintanya.
  Semua jawaban tersimpan di server (logs\grill-sessions), bukan di folder proyek.

Catatan: token di .env adalah kunci akses ke PC kamu. Jangan dibagikan.
'@
Write-Host $help.Replace('__TAKON_STATE__', $askState)
