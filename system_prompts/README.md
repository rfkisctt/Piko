# Piko system prompts

Satu folder untuk semua prompt. Tidak ada lagi teks system prompt yang ditulis
di dalam kode Rust atau TypeScript, semuanya dibaca dari sini. Dibuat oleh
**rfkisctt**, diperbarui **23 November 2026**.

Tidak ada lagi Piko 1, Piko 2, atau Piko 3. Satu file model, satu file arsip.

## Susunan

```
system_prompts/
├── manifest.json
├── README.md
├── models/
│   └── piko.md       # system prompt utama, hasil gabungan, utuh
├── archive/
│   └── piko.md       # arsip lengkap, hasil gabungan
├── context/
│   ├── env.md
│   ├── language-known.md
│   ├── language-unknown.md
│   ├── model-identity.md
│   ├── web-tool.md
│   └── translate.md
```

Isi ketiga prompt lama digabung apa adanya ke `models/piko.md`. Tanggal "hari
ini" di dalamnya sudah disesuaikan dengan 23 November 2026, tanggal historis
dibiarkan. Arsip ribuan file juga digabung jadi satu `archive/piko.md`.

## Identitas & model

Piko menjawab "aku Piko", bukan nama asisten lain. Kalau ditanya model apa,
jawabannya: **"I am Piko, using the model <model yang sedang dipakai user>."**
Nama model disuntikkan saat runtime dari model yang dipilih di Settings lewat
`context/model-identity.md`.

## Bahasa

Bahasa jawaban diambil dari bahasa yang paling banyak dipakai dalam pesan.
Contoh: "why u using this, kenapa gitu dah gajelas banget" dijawab Bahasa
Indonesia.

## Dipakai di mana

- `src-tauri/src/lib.rs` → `include_str!` untuk `models/piko.md` dan `context/*.md`.
- `src/main.ts` → `context/web-tool.md` lewat `?raw`.
- `src/translate.ts` → `context/translate.md` lewat `?raw`.
