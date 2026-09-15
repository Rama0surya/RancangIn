// Penyimpanan: SQLite lewat node:sqlite (built-in Node 24, tanpa dependensi npm).
//
// Catatan versi: node:sqlite butuh flag --experimental-sqlite di Node 22 dan tersedia
// tanpa flag mulai Node 24. Image Docker dikunci ke node:24-alpine karena itu.

import './lib/quiet.js';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { CFG } from './config.js';

fs.mkdirSync(path.dirname(CFG.dbPath), { recursive: true });

export const db = new DatabaseSync(CFG.dbPath);

// WAL: pembaca tidak memblokir penulis — penting karena satu permintaan streaming
// bisa memegang koneksi lama sementara permintaan lain menulis status task.
db.exec('PRAGMA journal_mode = WAL');
db.exec('PRAGMA foreign_keys = ON');
db.exec('PRAGMA busy_timeout = 5000');
db.exec('PRAGMA synchronous = NORMAL');

/* --------------------------------------------------------------- migrasi */

const MIGRATIONS = [
  {
    id: 1,
    name: 'init',
    sql: `
    CREATE TABLE users (
      id            TEXT PRIMARY KEY,
      email         TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      name          TEXT NOT NULL DEFAULT '',
      role          TEXT NOT NULL DEFAULT 'user',
      created_at    TEXT NOT NULL
    );

    CREATE TABLE sessions (
      id         TEXT PRIMARY KEY,
      user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );
    CREATE INDEX idx_sessions_user ON sessions(user_id);

    CREATE TABLE workspaces (
      id         TEXT PRIMARY KEY,
      owner_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name       TEXT NOT NULL,
      slug       TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL
    );

    CREATE TABLE workspace_members (
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role         TEXT NOT NULL DEFAULT 'member',
      created_at   TEXT NOT NULL,
      PRIMARY KEY (workspace_id, user_id)
    );
    CREATE INDEX idx_members_user ON workspace_members(user_id);

    CREATE TABLE plans (
      id           TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      created_by   TEXT REFERENCES users(id) ON DELETE SET NULL,
      name         TEXT NOT NULL,
      idea         TEXT NOT NULL DEFAULT '',
      status       TEXT NOT NULL DEFAULT 'active',
      share_slug   TEXT UNIQUE,
      created_at   TEXT NOT NULL,
      updated_at   TEXT NOT NULL
    );
    CREATE INDEX idx_plans_workspace ON plans(workspace_id, updated_at DESC);

    -- Gerbang tahap pipeline. status: todo | draft | locked
    CREATE TABLE plan_stages (
      plan_id    TEXT NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
      stage_id   TEXT NOT NULL,
      status     TEXT NOT NULL DEFAULT 'todo',
      model      TEXT,
      updated_at TEXT,
      PRIMARY KEY (plan_id, stage_id)
    );

    -- docs/*.md dan CLAUDE.md. Disimpan di DB, diekspor ke file saat diunduh.
    CREATE TABLE documents (
      plan_id    TEXT NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
      path       TEXT NOT NULL,
      content    TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL,
      PRIMARY KEY (plan_id, path)
    );

    CREATE TABLE features (
      id          TEXT PRIMARY KEY,
      plan_id     TEXT NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
      title       TEXT NOT NULL,
      summary     TEXT NOT NULL DEFAULT '',
      priority    TEXT NOT NULL DEFAULT 'MUST',
      status      TEXT NOT NULL DEFAULT 'draft',
      position    INTEGER NOT NULL DEFAULT 0,
      accepted_at TEXT,
      created_at  TEXT NOT NULL
    );
    CREATE INDEX idx_features_plan ON features(plan_id, position);

    CREATE TABLE subfeatures (
      id         TEXT PRIMARY KEY,
      feature_id TEXT NOT NULL REFERENCES features(id) ON DELETE CASCADE,
      title      TEXT NOT NULL,
      summary    TEXT NOT NULL DEFAULT '',
      status     TEXT NOT NULL DEFAULT 'draft',
      position   INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE INDEX idx_subfeatures_feature ON subfeatures(feature_id, position);

    -- status: todo | doing | done | failed
    CREATE TABLE tasks (
      id              TEXT PRIMARY KEY,
      plan_id         TEXT NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
      feature_id      TEXT REFERENCES features(id) ON DELETE CASCADE,
      subfeature_id   TEXT REFERENCES subfeatures(id) ON DELETE SET NULL,
      code            TEXT NOT NULL,
      title           TEXT NOT NULL,
      description     TEXT NOT NULL DEFAULT '',
      files_json      TEXT NOT NULL DEFAULT '[]',
      deps_json       TEXT NOT NULL DEFAULT '[]',
      acceptance_json TEXT NOT NULL DEFAULT '[]',
      status          TEXT NOT NULL DEFAULT 'todo',
      note            TEXT NOT NULL DEFAULT '',
      position        INTEGER NOT NULL DEFAULT 0,
      created_at      TEXT NOT NULL,
      updated_at      TEXT NOT NULL
    );
    CREATE INDEX idx_tasks_plan ON tasks(plan_id, position);
    CREATE INDEX idx_tasks_feature ON tasks(feature_id, position);
    CREATE UNIQUE INDEX idx_tasks_code ON tasks(plan_id, code);

    -- Jejak perubahan status, terutama dari CLI.
    CREATE TABLE task_events (
      id           TEXT PRIMARY KEY,
      task_id      TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      kind         TEXT NOT NULL,
      payload_json TEXT NOT NULL DEFAULT '{}',
      created_at   TEXT NOT NULL
    );
    CREATE INDEX idx_task_events_task ON task_events(task_id, created_at DESC);

    -- channel: interrogate (tahap 1) | prd (chat revisi PRD)
    CREATE TABLE chat_messages (
      id         TEXT PRIMARY KEY,
      plan_id    TEXT NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
      channel    TEXT NOT NULL,
      role       TEXT NOT NULL,
      content    TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX idx_chat_plan ON chat_messages(plan_id, channel, created_at);

    -- Tab Konteks: bahan yang ikut dibaca model saat menyusun & merevisi PRD.
    CREATE TABLE context_items (
      id         TEXT PRIMARY KEY,
      plan_id    TEXT NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
      kind       TEXT NOT NULL DEFAULT 'note',
      title      TEXT NOT NULL DEFAULT '',
      body       TEXT NOT NULL DEFAULT '',
      enabled    INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );
    CREATE INDEX idx_context_plan ON context_items(plan_id, created_at);

    CREATE TABLE cli_tokens (
      id           TEXT PRIMARY KEY,
      user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash   TEXT NOT NULL UNIQUE,
      name         TEXT NOT NULL DEFAULT '',
      created_at   TEXT NOT NULL,
      last_used_at TEXT
    );
    CREATE INDEX idx_cli_tokens_user ON cli_tokens(user_id);

    -- Alur device-code untuk perintah "rancang login".
    CREATE TABLE cli_pending (
      code       TEXT PRIMARY KEY,
      user_code  TEXT NOT NULL UNIQUE,
      token      TEXT,
      approved   INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );

    CREATE TABLE usage_log (
      id                TEXT PRIMARY KEY,
      user_id           TEXT REFERENCES users(id) ON DELETE SET NULL,
      plan_id           TEXT REFERENCES plans(id) ON DELETE SET NULL,
      tier              TEXT NOT NULL DEFAULT '',
      model             TEXT NOT NULL,
      purpose           TEXT NOT NULL DEFAULT '',
      prompt_tokens     INTEGER NOT NULL DEFAULT 0,
      completion_tokens INTEGER NOT NULL DEFAULT 0,
      credits           REAL NOT NULL DEFAULT 0,
      ok                INTEGER NOT NULL DEFAULT 1,
      created_at        TEXT NOT NULL
    );
    CREATE INDEX idx_usage_created ON usage_log(created_at DESC);
    CREATE INDEX idx_usage_plan ON usage_log(plan_id);
    `
  },

  {
    id: 2,
    name: 'interview',
    sql: `
    -- Gaya interogasi dipilih pengguna saat plan dibuat:
    --   form  = pertanyaan satu per satu dengan saran jawaban
    --   esai  = pengguna menulis bebas, termasuk stack pilihannya
    ALTER TABLE plans ADD COLUMN interview_mode TEXT NOT NULL DEFAULT 'form';

    -- Catatan stack kalau pengguna memilih menentukannya sendiri. Jadi batasan
    -- keras di tahap 3, bukan sekadar catatan.
    ALTER TABLE plans ADD COLUMN stack_note TEXT NOT NULL DEFAULT '';

    -- Satu baris = satu pertanyaan beserta jawabannya. Jawaban disimpan langsung
    -- di baris pertanyaannya supaya autosave cukup satu UPDATE tanpa join.
    CREATE TABLE interview_questions (
      id           TEXT PRIMARY KEY,
      plan_id      TEXT NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
      round        INTEGER NOT NULL DEFAULT 1,
      position     INTEGER NOT NULL DEFAULT 0,
      required     INTEGER NOT NULL DEFAULT 1,
      question     TEXT NOT NULL,
      hint         TEXT NOT NULL DEFAULT '',
      kind         TEXT NOT NULL DEFAULT 'text',
      options_json TEXT NOT NULL DEFAULT '[]',
      choices_json TEXT NOT NULL DEFAULT '[]',
      answer_text  TEXT NOT NULL DEFAULT '',
      skipped      INTEGER NOT NULL DEFAULT 0,
      answered_at  TEXT,
      created_at   TEXT NOT NULL
    );
    CREATE INDEX idx_interview_plan ON interview_questions(plan_id, round, position);
    `
  },

  {
    id: 3,
    name: 'model-pilihan',
    sql: `
    -- Setelan yang boleh diubah dari antarmuka tanpa menyalakan ulang container.
    -- Bentuk kunci-nilai supaya setelan berikutnya tidak perlu migrasi lagi.
    -- Kunci yang dipakai sekarang: 'models' -> {"reasoning":..,"draft":..,"fast":..}
    CREATE TABLE app_settings (
      key        TEXT PRIMARY KEY,
      value      TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    -- Timpaan model khusus satu plan. JSON dengan bentuk yang sama seperti
    -- setelan global; kunci yang hilang atau bernilai null berarti "ikut global".
    -- Plan lama otomatis bernilai '{}', jadi perilakunya persis seperti sebelumnya.
    ALTER TABLE plans ADD COLUMN model_overrides TEXT NOT NULL DEFAULT '{}';
    `
  },

  {
    id: 4,
    name: 'strict-model-dan-interogasi-adaptif',
    sql: `
    -- Jawaban yang akan diasumsikan model kalau pertanyaan ini dilewati. Dibuat
    -- bersamaan dengan pertanyaannya, jadi tidak ada panggilan model tambahan.
    ALTER TABLE interview_questions ADD COLUMN suggestion TEXT NOT NULL DEFAULT '';

    -- Jejak eksekusi tahap yang kini lepas dari umur koneksi HTTP. Dipakai untuk
    -- menyambung kembali setelah pengguna pindah tab, dan untuk menandai job yang
    -- mati karena proses dimulai ulang di tengah jalan.
    -- run_status: '' | 'running' | 'done' | 'error' | 'stopped' | 'interrupted'
    ALTER TABLE plan_stages ADD COLUMN run_status TEXT NOT NULL DEFAULT '';
    ALTER TABLE plan_stages ADD COLUMN run_started_at TEXT;

    -- Model bawaan ditaruh sebagai SETELAN GLOBAL, bukan di rantai .env. Bedanya
    -- menentukan: rantai .env sengaja dikecualikan dari mode strict, sedangkan
    -- setelan global adalah pilihan eksplisit sehingga strict berlaku padanya.
    -- INSERT OR IGNORE supaya database yang sudah punya pilihan admin tidak tertimpa.
    INSERT OR IGNORE INTO app_settings (key, value, updated_at)
    VALUES ('models', '{"reasoning":"ds/deepseek-v4-flash","draft":"ds/deepseek-v4-flash","fast":"ds/deepseek-v4-flash"}', datetime('now'));

    -- Saklar darurat admin. '0' = strict (tanpa cadangan). Dinyalakan sementara
    -- kalau saldo penyedia utama belum terisi.
    INSERT OR IGNORE INTO app_settings (key, value, updated_at)
    VALUES ('allow_fallback', '0', datetime('now'));
    `
  },

  {
    id: 5,
    name: 'task-baca-dan-verifikasi',
    sql: `
    -- Dua field yang menentukan biaya konteks dan cara membuktikan pekerjaan.
    --
    -- read_json: bagian dokumen yang perlu dibaca untuk task INI saja. Menggantikan
    -- perintah lama "baca seluruh docs/" yang terukur menghabiskan 30 ribu token per
    -- sesi task — 94% jendela konteks model 32k, sebelum satu baris kode dibaca.
    --
    -- verify: satu perintah yang bisa diketik beserta keluaran yang diharapkan,
    -- diambil dari perintah yang sudah dikunci di tahap Stack. Sebelumnya acceptance
    -- criteria menuntut bukti berupa keluaran test, tapi tidak ada satu pun dokumen
    -- yang memutuskan perintah test itu apa.
    ALTER TABLE tasks ADD COLUMN read_json TEXT NOT NULL DEFAULT '[]';
    ALTER TABLE tasks ADD COLUMN verify TEXT NOT NULL DEFAULT '';
    `
  },

  {
    id: 6,
    name: 'riwayat-dokumen',
    sql: `
    -- Setiap keadaan dokumen yang pernah tersimpan.
    --
    -- Sebelum ini, tabel documents hanya menyimpan keadaan TERAKHIR: menjalankan
    -- ulang sebuah tahap, satu permintaan revisi lewat chat, atau satu suntingan
    -- manual menimpa versi sebelumnya tanpa sisa. Kalau hasil barunya lebih buruk,
    -- tidak ada cara membandingkan apalagi mengembalikan — dan itu kerugian yang
    -- tidak terlihat sampai terjadi. Toolkit sejenis mendapat ini gratis dari git;
    -- Rancang menyimpan dokumennya di basis data, jadi harus disediakan sendiri.
    --
    -- Isi disimpan utuh per versi, bukan sebagai selisih. Dokumen di sini paling
    -- besar puluhan kilobita, dan menyimpan utuh membuat setiap baris bisa dibaca
    -- serta dipulihkan sendiri tanpa menyusun ulang rantai selisih.
    --
    -- source: 'stage:<id>' | 'chat' | 'manual' | 'progress' | 'restore'
    CREATE TABLE document_versions (
      id         TEXT PRIMARY KEY,
      plan_id    TEXT NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
      path       TEXT NOT NULL,
      content    TEXT NOT NULL,
      source     TEXT NOT NULL DEFAULT '',
      model      TEXT NOT NULL DEFAULT '',
      bytes      INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE INDEX idx_docver ON document_versions(plan_id, path, created_at DESC);

    -- Dokumen yang sudah ada sebelum migrasi ini dicatat sebagai versi pertamanya,
    -- supaya riwayatnya tidak mulai dari kekosongan dan diff pertama punya pembanding.
    INSERT INTO document_versions (id, plan_id, path, content, source, model, bytes, created_at)
    SELECT lower(hex(randomblob(7))), plan_id, path, content, 'awal', '', length(content), updated_at
    FROM documents WHERE trim(content) <> '';
    `
  },

  {
    id: 7,
    name: 'prinsip-workspace',
    sql: `
    -- Aturan yang berlaku untuk SEMUA plan di workspace ini.
    --
    -- Sebelum ini satu-satunya tempat aturan proyek hidup adalah CLAUDE.md, yang
    -- dihasilkan di tahap 10 — artinya ia KELUARAN, bukan masukan. Akibatnya tiap
    -- plan baru mulai dari nol: keputusan yang sama diulang, dan keputusan yang
    -- berbeda tidak pernah ketahuan berbeda sampai kodenya ditulis.
    --
    -- Prinsip di sini masuk sebagai batasan sejak tahap 1, dan tahap Audit ikut
    -- memeriksanya. Kosong berarti tidak ada batasan tambahan — perilakunya sama
    -- persis seperti sebelum migrasi ini.
    ALTER TABLE workspaces ADD COLUMN principles TEXT NOT NULL DEFAULT '';
    `
  },

  {
    id: 8,
    name: 'pindaian-repo',
    sql: `
    -- Ringkasan repo yang sudah ada, dikirim CLI lewat "rancang scan".
    --
    -- Sampai sekarang satu-satunya masukan Rancang adalah satu paragraf ide, dan
    -- seluruh pipeline mengasumsikan proyek dimulai dari nol. Dipakai pada repo
    -- yang sudah berjalan, hasilnya mengusulkan membangun ulang yang sudah ada,
    -- memilih stack yang bertabrakan dengan yang terpasang, dan menulis task yang
    -- menyebut berkas yang tidak pernah ada.
    --
    -- Isinya JSON: daftar berkas, manifest, README, dan keterangan git. Kolom
    -- kosong berarti plan greenfield — perilakunya persis seperti sebelum ini.
    ALTER TABLE plans ADD COLUMN repo_json TEXT NOT NULL DEFAULT '';
    `
  },

  {
    id: 9,
    name: 'perubahan-bertahap',
    sql: `
    -- Satu permintaan perubahan terhadap plan yang sudah jadi.
    --
    -- Sebelum ini, mengubah satu keputusan berarti membuka kunci tahapnya — dan
    -- membuka kunci menurunkan SELURUH tahap sesudahnya jadi draf sekaligus.
    -- Perlindungannya benar, tapi akibatnya iterasi kedua sebuah proyek jadi
    -- lebih mahal daripada membuat plan baru dari nol.
    --
    -- status: open | applied | cancelled
    CREATE TABLE plan_changes (
      id            TEXT PRIMARY KEY,
      plan_id       TEXT NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
      request       TEXT NOT NULL,
      entry_json    TEXT NOT NULL DEFAULT '[]',
      affected_json TEXT NOT NULL DEFAULT '[]',
      reason        TEXT NOT NULL DEFAULT '',
      model         TEXT NOT NULL DEFAULT '',
      status        TEXT NOT NULL DEFAULT 'open',
      created_at    TEXT NOT NULL,
      applied_at    TEXT
    );
    CREATE INDEX idx_changes_plan ON plan_changes(plan_id, created_at DESC);

    -- Penanda "isinya tidak bisa dipercaya lagi", TANPA membuang kuncinya.
    --
    -- Inilah bedanya dengan membuka kunci: dokumennya tetap terbaca, kemajuannya
    -- tetap terlihat, dan kamu yang memutuskan tahap mana benar-benar perlu
    -- dijalankan ulang — bukan sistem yang memutuskan dengan menghapus semuanya.
    ALTER TABLE plan_stages ADD COLUMN stale INTEGER NOT NULL DEFAULT 0;
    `
  },

  {
    id: 10,
    name: 'tahap-terpotong',
    sql: `
    -- Apakah jawaban model pada tahap ini terpotong batas panjang.
    --
    -- Sebelumnya ini cuma notifikasi sekilas di layar: 'truncated' diteruskan ke
    -- browser, ditampilkan sebagai toast, lalu hilang. Tidak disimpan, dan tidak
    -- dihitung oleh vonis kesiapan.
    --
    -- Akibatnya justru pada berkas yang paling penting. docs/03-tasks.md yang
    -- terpotong di ekornya menghasilkan task terakhir tanpa Verifikasi dan tanpa
    -- Acceptance criteria — dan plan-nya tetap dinyatakan SIAP DIKERJAKAN, karena
    -- yang dihitung hanya jumlah blocker, jumlah task, dan tahap yang belum
    -- terkunci. Kolom ini yang membuat keadaan itu bisa dilihat dan dihitung.
    ALTER TABLE plan_stages ADD COLUMN truncated INTEGER NOT NULL DEFAULT 0;
    `
  }
];

function migrate() {
  const current = db.prepare('PRAGMA user_version').get().user_version ?? 0;
  for (const m of MIGRATIONS) {
    if (m.id <= current) continue;
    db.exec('BEGIN');
    try {
      db.exec(m.sql);
      db.exec(`PRAGMA user_version = ${m.id}`);
      db.exec('COMMIT');
      console.log(`[db] migrasi ${m.id} (${m.name}) diterapkan`);
    } catch (err) {
      db.exec('ROLLBACK');
      throw new Error(`Migrasi ${m.id} (${m.name}) gagal: ${err.message}`);
    }
  }
}
migrate();

/* ---------------------------------------------------------------- helper */

// node:sqlite tidak menyimpan cache statement sendiri; menyiapkan ulang SQL yang
// sama ribuan kali terukur boros, jadi disimpan di sini.
const stmtCache = new Map();
const prep = (sql) => {
  let s = stmtCache.get(sql);
  if (!s) {
    s = db.prepare(sql);
    stmtCache.set(sql, s);
  }
  return s;
};

export const get = (sql, ...params) => prep(sql).get(...params);
export const all = (sql, ...params) => prep(sql).all(...params);
export const run = (sql, ...params) => prep(sql).run(...params);

/** Jalankan fn dalam satu transaksi. Pemanggilan bersarang ikut transaksi terluar. */
let txDepth = 0;
export function tx(fn) {
  if (txDepth > 0) return fn();
  db.exec('BEGIN');
  txDepth++;
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  } finally {
    txDepth--;
  }
}

/** ID pendek, ramah URL, tidak berurutan. */
const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
export function newId(len = 14) {
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) out += ALPHABET[bytes[i] % ALPHABET.length];
  return out;
}

export const nowIso = () => new Date().toISOString();

export function slugify(s, fallback = 'proyek') {
  const base = String(s || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 48)
    .replace(/^-+|-+$/g, '');
  return base || fallback;
}

/** Pastikan slug unik pada satu kolom tabel dengan menambah sufiks angka. */
export function uniqueSlug(table, column, base) {
  let slug = base;
  let n = 2;
  while (get(`SELECT 1 AS x FROM ${table} WHERE ${column} = ?`, slug)) slug = `${base}-${n++}`;
  return slug;
}

/** Tutup rapi: checkpoint WAL supaya tidak ada file -wal menggantung setelah SIGTERM. */
export function closeDb() {
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  } catch {
    /* biarkan, sedang ditutup */
  }
  try {
    db.close();
  } catch {
    /* sudah tertutup */
  }
}
