# Rancang

**Rancang** adalah aplikasi untuk mengubah ide aplikasi yang masih berupa satu paragraf menjadi **rencana pengembangan yang siap diberikan ke coding agent**.

Rancang memecah proses perencanaan menjadi **10 tahap yang saling bergantung**:

1. **Interogasi** — AI menggali kebutuhan dan tujuan aplikasi.
2. **Brief** — merangkum ide dan kebutuhan utama.
3. **Stack** — menentukan teknologi yang akan digunakan.
4. **Fitur** — menyusun PRD dan daftar fitur.
5. **Alur & Halaman** — menentukan user flow dan struktur halaman.
6. **Skema Data** — merancang struktur database.
7. **Kontrak Teknis** — menentukan aturan dan kebutuhan teknis.
8. **Audit** — memeriksa konsistensi dan kelengkapan rencana.
9. **Task** — mengubah rencana menjadi task implementasi yang terstruktur.
10. **Aturan Agent** — menghasilkan `CLAUDE.md` dan dokumen kickoff untuk coding agent.

Setiap tahap harus **dikunci sebelum tahap berikutnya berjalan**. Dengan begitu, keputusan penting dibuat secara bertahap dan hasil tahap sebelumnya menjadi fondasi yang jelas untuk tahap berikutnya.

## Memasang

Rancang berjalan sebagai satu container Docker dengan satu volume data. Server-nya tidak
punya dependensi npm sama sekali, dan seluruh datanya — plan, dokumen, task, akun — ada
di satu volume, jadi mencadangkannya berarti mencadangkan satu berkas arsip.

```bash
git clone <url-repositori-kamu> /opt/rancang
cd /opt/rancang
cp .env.example .env          # isi LLM_API_KEY, APP_URL, TRUST_PROXY=1
docker compose run --rm app node scripts/preflight.mjs   # pastikan gateway terjangkau
docker compose up -d --build
```

**[DEPLOY.md](DEPLOY.md) berisi panduan lengkapnya**: pemasangan Docker di Ubuntu, nginx
dan sertifikat, firewall, penutupan pendaftaran, pencadangan terjadwal beserta cara
memulihkannya, prosedur pembaruan, dan daftar gejala beserta penyebabnya.

### Dua Cara Berinteraksi

Rancang menyediakan dua mode:

* **Biarkan AI pilih** — pengguna menjawab pertanyaan terstruktur melalui form dengan pilihan yang bisa diklik.
* **Pilih sendiri** — pengguna berdiskusi bebas dengan AI dan dapat menentukan teknologi serta batasan proyek sendiri.

Keduanya menghasilkan satu konteks yang sama untuk digunakan dalam proses perencanaan.

### Dari Rencana Menjadi Pekerjaan

Setelah seluruh dokumen selesai, Rancang mengubahnya menjadi pekerjaan yang bisa langsung dikerjakan:

* Fitur dan task dihasilkan secara deterministik dari dokumen.
* Sub-fitur dibantu AI.
* Task dapat dikelola melalui **Kanban**.
* **Roadmap** menampilkan hubungan Plan → Fitur → Sub-fitur beserta progresnya.
* **Chat PRD** memungkinkan pengguna meminta perubahan langsung pada dokumen.
* **CLI** memungkinkan dokumen ditarik ke repository dan status task dikirim kembali ke Rancang.

### AI yang Bisa Dipilih Sendiri

Rancang tidak mengunci pengguna pada satu penyedia AI. Pengguna dapat menentukan **endpoint dan model sendiri**, termasuk beberapa model sebagai fallback.

Model dapat dibagi berdasarkan kebutuhan:

* **Reasoning** — untuk interogasi, stack, skema data, kontrak teknis, dan audit.
* **Draft** — untuk menyusun dokumen: brief, fitur, alur & halaman, task, dan aturan agent.
* **Fast** — untuk pekerjaan yang sering dipanggil seperti sub-fitur dan chat PRD.

### Memilih Model Sebelum Eksekusi

Rantai model di `.env` adalah nilai awal sekaligus jaring pengaman, bukan satu-satunya cara mengaturnya:

* **Setelan global** (halaman Setelan, khusus admin) mengganti model tiap tier untuk semua plan, tanpa menyalakan ulang container.
* **Timpaan per plan** dipasang langsung dari baris tahap di halaman plan, dan berlaku untuk semua tahap yang memakai tier yang sama.
* **Model yang sedang mati tetap bisa dipilih.** Penyedia yang kehabisan token akan terisi lagi, jadi pilihannya disimpan dan kembali terpakai begitu penyedianya hidup.

Model pilihan ditaruh di **depan** rantai, bukan menggantikannya. Kalau ternyata tidak bisa dipakai, permintaan tetap jalan lewat cadangan berikutnya — dan pengalihan itu **diberitahukan**, lengkap dengan alasannya, bukan terjadi diam-diam.

Dengan demikian, Rancang dapat dijalankan menggunakan gateway AI, API provider, maupun model yang tersedia di server pribadi.

**Rancang bukan coding agent. Rancang adalah lapisan perencanaan sebelum coding agent bekerja.**

Alih-alih memberikan ide mentah langsung kepada AI dan berharap AI mengambil ratusan keputusan dengan benar, Rancang membantu menghasilkan **PRD, arsitektur, task, roadmap, dan aturan agent yang konsisten** terlebih dahulu.

Hasil akhirnya adalah sebuah **project blueprint yang siap dibawa ke repository dan digunakan oleh coding agent untuk mulai membangun aplikasi.**
