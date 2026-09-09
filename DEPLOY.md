# Memasang Rancang di server Ubuntu

Panduan ini ditulis untuk diikuti dari nol sampai aplikasi bisa dibuka lewat domain
dengan HTTPS. Diuji di Ubuntu 22.04 dan 24.04.

Yang perlu kamu punya: satu server Ubuntu, satu domain yang sudah diarahkan ke IP-nya,
dan satu kunci API untuk gateway model yang kamu pakai.

---

## Yang akan berjalan di server

```
internet  →  nginx (443, TLS)  →  127.0.0.1:8710  →  container rancang
                                                          │
                                                          └── volume rancang-data
                                                              (SQLite: plan, dokumen,
                                                               task, akun — semuanya)
```

Container tidak menghadap internet langsung: compose mengikatnya ke `127.0.0.1` saja.
Semua lalu lintas dari luar lewat nginx. Aplikasinya sendiri tidak punya satu pun
dependensi npm di sisi server, dan seluruh datanya ada di **satu volume Docker** —
jadi mencadangkannya berarti mencadangkan satu berkas arsip.

---

## 1. Pasang Docker

```bash
sudo apt update
sudo apt install -y ca-certificates curl git
sudo install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg | sudo tee /etc/apt/keyrings/docker.asc > /dev/null
sudo chmod a+r /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo $VERSION_CODENAME) stable" | sudo tee /etc/apt/sources.list.d/docker.list > /dev/null
sudo apt update
sudo apt install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
```

Supaya tidak perlu `sudo` tiap kali:

```bash
sudo usermod -aG docker "$USER"
newgrp docker
docker compose version
```

> Pakai paket resmi Docker, bukan `docker.io` dari repositori Ubuntu. Yang terakhir
> sering tertinggal dan belum tentu membawa plugin `compose`.

---

## 2. Ambil kode dan susun `.env`

```bash
sudo mkdir -p /opt/rancang && sudo chown "$USER" /opt/rancang
git clone <url-repositori-kamu> /opt/rancang
cd /opt/rancang
cp .env.example .env
```

Sunting `.env`. Yang **wajib** kamu isi atau ubah untuk pemasangan di server:

| Kunci | Isi | Kenapa |
|---|---|---|
| `LLM_API_KEY` | kunci gateway model kamu | tanpa ini semua pemanggilan model gagal |
| `LLM_BASE_URL` | alamat gateway | lihat langkah 3 kalau alamatnya di jaringan privat |
| `APP_URL` | `https://rancang.domainkamu.com` | dipakai halaman login CLI untuk menampilkan alamat yang benar |
| `TRUST_PROXY` | `1` | **penting** — lihat kotak di bawah |
| `APP_SECRET` | 64 karakter acak | biar sesi tidak hangus; kosongkan kalau ingin dibuatkan otomatis |

```bash
# kalau ingin mengisi APP_SECRET sendiri
openssl rand -hex 32
```

> **Kenapa `TRUST_PROXY=1` penting.** nginx meneruskan alamat pengunjung lewat header
> `X-Forwarded-For`. Kalau aplikasi tidak diberi tahu bahwa ada proxy tepercaya di
> depan, ia sengaja mengabaikan header itu — dan pembatas laju login jadi memakai
> alamat container, yang sama untuk semua orang. Isi `1` kalau hanya ada nginx.
> Isi `2` kalau ada CDN (Cloudflare) di depan nginx.
>
> Kalau lupa, aplikasi tetap jalan tapi memberi tahu kamu: peringatannya muncul di
> halaman **Setelan** dan di `/api/health`.

`HOST`, `PORT`, dan `DATA_DIR` tidak perlu diutak-atik — `docker-compose.yml` sudah
menimpanya dengan nilai yang benar untuk di dalam container.

---

## 3. Pastikan gateway model terjangkau

Ini penyebab kegagalan paling sering, dan paling membingungkan kalau tidak diperiksa
lebih dulu: aplikasinya menyala, tapi setiap tahap gagal.

```bash
docker compose build
docker compose run --rm app node scripts/preflight.mjs
```

Skrip itu memeriksa berurutan: `DATA_DIR` bisa ditulis, kunci API terisi, port gateway
terjangkau lewat TCP, katalog model terbaca, dan tiap tier punya model siap pakai.

**Kalau gateway kamu berada di jaringan Tailscale** (alamatnya `100.x.y.z`), container
di jaringan bridge tidak otomatis bisa menjangkaunya. Pilih salah satu:

1. **Gabungkan server ke tailnet yang sama** — cara paling rapi:
   ```bash
   curl -fsSL https://tailscale.com/install.sh | sh
   sudo tailscale up
   ```
   Lalu jalankan preflight lagi.

2. **Pakai jaringan host** — paling sederhana, tapi container ikut melihat seluruh
   jaringan host. Di `docker-compose.yml`, tambahkan `network_mode: host` pada layanan
   `app` lalu hapus blok `ports`. Aplikasi akan mendengar di `0.0.0.0:8710`, jadi
   **pastikan firewall menutup 8710 dari luar** (langkah 6).

Jangan lanjut sebelum preflight lolos.

---

## 4. Nyalakan

```bash
docker compose up -d --build
docker compose ps          # STATUS harus jadi "healthy" dalam ~30 detik
docker compose logs -f app
```

Saat boot, log menyebutkan gateway, jumlah model di katalog, dan model utama tiap tier.
Kalau ada yang salah, di sanalah tertulis.

---

## 5. Buat akun pertama, lalu tutup pendaftaran

Buka `http://127.0.0.1:8710` lewat terowongan SSH, atau tunggu sampai nginx siap
(langkah 6) lalu buka domainnya.

```bash
# dari laptop kamu
ssh -L 8710:127.0.0.1:8710 pengguna@server
```

Daftar lewat halaman **Daftar**. **Akun pertama otomatis jadi admin.**

Setelah akunmu jadi, tutup pendaftaran supaya tidak ada orang lain yang bisa mendaftar:

```bash
sed -i 's/^ALLOW_SIGNUP=.*/ALLOW_SIGNUP=false/' .env
docker compose up -d
```

Kalau kamu memang ingin mengundang orang lain, jangan matikan `ALLOW_SIGNUP` — isi
`SIGNUP_INVITE_CODE` saja, dan pendaftaran akan meminta kode itu.

---

## 6. nginx dan sertifikat

```bash
sudo apt install -y nginx certbot python3-certbot-nginx

sudo cp deploy/nginx.conf /etc/nginx/sites-available/rancang
sudo sed -i 's/rancang\.domainkamu\.com/rancang.domainmu.com/' /etc/nginx/sites-available/rancang
sudo ln -s /etc/nginx/sites-available/rancang /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx

sudo certbot --nginx -d rancang.domainmu.com
```

`deploy/nginx.conf` sudah memuat tiga setelan yang **tidak boleh dihapus**:
`proxy_buffering off` (tanpa ini jawaban model baru muncul sekaligus di akhir dan efek
mengetik hilang), `proxy_read_timeout 600s` (tahap Task bisa berjalan beberapa menit),
dan `X-Forwarded-Proto` (dipakai aplikasi untuk memasang flag `Secure` pada cookie sesi).

Firewall:

```bash
sudo ufw allow OpenSSH
sudo ufw allow 'Nginx Full'
sudo ufw enable
sudo ufw status
```

Port 8710 tidak perlu — dan tidak boleh — dibuka.

---

## 7. Pencadangan

Seluruh data ada di volume `rancang-data`. Satu arsip sudah mencakup semuanya.

```bash
chmod +x deploy/*.sh
./deploy/backup.sh
```

Bawaannya menulis ke `/var/backups/rancang` dan menyimpan 14 hari terakhir. Bisa diubah:

```bash
BACKUP_DIR=/mnt/cadangan KEEP_DAYS=30 ./deploy/backup.sh
```

Jadwalkan harian:

```bash
sudo crontab -e
# tiap hari 03.15
15 3 * * * cd /opt/rancang && ./deploy/backup.sh >> /var/log/rancang-backup.log 2>&1
```

**Skrip ini menghentikan container sekitar dua detik sebelum menyalin.** Itu disengaja:
SQLite di sini berjalan dengan WAL, dan menyalin berkasnya selagi ada penulisan
menghasilkan arsip yang robek — yang baru ketahuan rusak justru saat kamu paling
membutuhkannya.

Memulihkan:

```bash
./deploy/restore.sh /var/backups/rancang/rancang-20260909-031500.tar.gz
```

Perintah itu menimpa seluruh data yang ada sekarang, jadi ia meminta kamu mengetik
`PULIHKAN` dan menyimpan keadaan sekarang ke `/tmp` lebih dulu — supaya salah pilih
arsip masih bisa dibatalkan.

> Uji pemulihanmu sekali, sekarang, selagi belum ada data penting. Cadangan yang belum
> pernah dicoba dipulihkan belum tentu cadangan.

---

## 8. Memperbarui

```bash
cd /opt/rancang
./deploy/update.sh
```

Skrip itu menarik kode terbaru, **mencadangkan lebih dulu**, membangun ulang, lalu
menunggu sampai container sehat. Pencadangan sengaja dilakukan sebelum build karena
pembaruan bisa membawa migrasi basis data, dan migrasi tidak bisa dibatalkan.

Kalau ingin manual:

```bash
git pull && ./deploy/backup.sh && docker compose up -d --build
```

Migrasi berjalan sendiri saat boot dan tercatat di log (`[db] migrasi N (nama) diterapkan`).

---

## 9. Kalau ada yang salah

| Gejala | Periksa |
|---|---|
| Container `unhealthy` | `docker compose logs --tail 50 app` — biasanya gateway model tidak terjangkau |
| Semua tahap gagal | `docker compose exec app node scripts/preflight.mjs` |
| Jawaban model muncul sekaligus di akhir | `proxy_buffering off` hilang dari konfigurasi nginx |
| Tahap panjang terputus di tengah | naikkan `proxy_read_timeout` di nginx dan `LLM_TIMEOUT_MS` di `.env` |
| Ter-logout tiap deploy | `APP_SECRET` kosong dan `DATA_DIR` tidak bisa ditulis |
| Peringatan `TRUST_PROXY=0` di Setelan | isi `TRUST_PROXY=1` di `.env` lalu `docker compose up -d` |
| Ingin ganti model tanpa restart | halaman **Setelan** — tidak perlu menyentuh `.env` lagi |

Memeriksa dari dalam container:

```bash
docker compose exec app node scripts/preflight.mjs   # konfigurasi dan jangkauan gateway
docker compose exec app node scripts/selftest.mjs    # logika murni, tidak menyentuh jaringan
docker compose exec app sh -c 'ls -la /app/data'     # basis data ada dan bisa ditulis
```

---

## Daftar periksa sebelum dianggap selesai

- [ ] `docker compose ps` menunjukkan `healthy`
- [ ] `preflight.mjs` lolos seluruhnya
- [ ] Domain terbuka lewat HTTPS, sertifikat berlaku
- [ ] `TRUST_PROXY` terisi, dan halaman Setelan tidak menampilkan peringatan
- [ ] `ALLOW_SIGNUP=false` (atau `SIGNUP_INVITE_CODE` terisi)
- [ ] `ufw status` menunjukkan 8710 tidak terbuka
- [ ] `./deploy/backup.sh` menghasilkan arsip, dan `restore.sh` sudah dicoba sekali
- [ ] Cron pencadangan terpasang
- [ ] Satu plan dijalankan penuh sampai tahap Task, hasilnya benar
