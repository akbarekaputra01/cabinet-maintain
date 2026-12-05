# CABTAIN — Cabinet Maintain

Sistem prototipe kontrol akses dan audit trail kabinet pintar berbasis **ESP32 DevKit V1**, **RFID RC522**, **Reed Switch (MC-38)**, **Relay 5V (`JD-VCC`) + Solenoid Door Lock 12V**, **EMQX Cloud (MQTT TLS)**, dan **Web Dashboard real-time (Node.js + SQLite)**.

> **Prototype notice:** Otentikasi berbasis UID RFID saja tidak disarankan sebagai satu-satunya kontrol keamanan untuk produksi karena UID kartu dapat diduplikasi. Firmware saat ini juga belum melakukan buffering event lokal (LittleFS) saat koneksi jaringan terputus.

---

## Struktur Proyek

```text
cabinet-maintain/
├── src/
│   └── main.cpp                 # Firmware ESP32 (RFID, reed switch, solenoid pulse, LED, MQTT TLS)
├── include/
│   ├── secrets.example.h        # Template kredensial Wi-Fi, EMQX, dan daftar UID kartu
│   ├── secrets.h                # Kredensial privat (di-ignore Git)
│   └── emqxsl_ca.h              # Sertifikat CA TLS untuk EMQX Cloud
├── docs/
│   └── wiring-diagram.svg       # Diagram pengkabelan lengkap bergaya Fritzing
├── dashboard/
│   ├── package.json             # Dependensi & skrip Node.js
│   ├── .env.example             # Template konfigurasi dashboard
│   ├── schema.sql               # Skema SQLite (siap migrasi ke PostgreSQL)
│   ├── src/
│   │   ├── server.js            # HTTP server, REST API, & SSE real-time stream
│   │   ├── mqttClient.js        # Subscriber MQTT TLS ke EMQX Cloud
│   │   ├── db.js                # State machine kabinet & query SQLite
│   │   └── config.js            # Loader .env + fallback ../include/secrets.h
│   └── public/
│       ├── index.html           # UI Dashboard CABTAIN
│       ├── styles.css           # Styling dark control-room UI
│       └── app.js               # Frontend live stream, filter, simulator, & direktori kartu
├── platformio.ini               # Konfigurasi build & library PlatformIO
└── README.md
```

---

## Kebutuhan Hardware & Software

### Hardware
- **1× ESP32 DOIT DevKit V1** (30-pin)
- **1× Modul RFID RC522** (13.56 MHz) + kartu/tag RFID
- **1× Sensor Pintu Magnetik / Reed Switch** (`MC-38` atau reed switch kaca + magnet)
- **1× Solenoid Door Lock 12V DC** (*fail-secure*, tipe mulut pengait 4-kabel)
- **1× Modul Relay 1-Channel 5V** dengan optocoupler (`JD-VCC` / `VCC`)
- **1× Dioda `1N4007`** (*flyback diode* paralel di koil solenoid)
- **2× LED RGB** (Lock Status & Network Status) + **6× Resistor `220–330 Ω`**
- **1× Adaptor 12V DC** (1A–2A) + **DC Jack Female**
- **1× Step-Down Buck Converter (12V → 5V)**

### Software
- **VS Code** + ekstensi **PlatformIO IDE** (untuk build & upload firmware ESP32)
- **Node.js v22.5+ / v24+** (menggunakan modul bawaan `node:sqlite`)
- **Wi-Fi 2.4 GHz** dan deployment **EMQX Cloud Serverless**

---

## Wiring & Diagram Rangkaian

Lihat diagram lengkap bergaya Fritzing di **[`docs/wiring-diagram.svg`](docs/wiring-diagram.svg)**.

### 1. Jalur Daya (Adaptor 12V, Step-Down 5V, ESP32)
| Sumber | Tujuan | Catatan |
|---|---|---|
| `Adaptor 12V (+)` | `Step-Down IN+` | Sumber tegangan step-down |
| `Adaptor 12V (+)` | `Relay COM` | Sumber 12V untuk solenoid |
| `Adaptor 12V (-)` | `Step-Down IN-` | Ground sumber 12V |
| `Adaptor 12V (-)` | `Solenoid Koil Hitam (tebal)` | Jalur balik 12V solenoid |
| `Step-Down OUT+ (5V)` | `ESP32 VIN` & `Relay JD-VCC` | **Wajib kalibrasi tepat `5.0V` dulu** |
| `Step-Down OUT- (GND)` | `ESP32 GND` & `Relay GND` | Common ground |

> **Peringatan keamanan:**
> - **Jangan pernah** menghubungkan tegangan 12V ke pin mana pun pada ESP32.
> - **Cabut kabel `ESP32 VIN`** dari Step-Down (atau matikan adaptor 12V) setiap kali mencolokkan USB laptop untuk upload kode.

### 2. Modul Relay 5V (`JD-VCC` / `VCC`), Dioda `1N4007`, & Solenoid 4-Kabel
> **Cabut dan simpan tutup plastik (*jumper cap*) `JD-VCC`–`VCC`** agar jalur 5V koil relay dan logika 3.3V optocoupler terpisah.

| Pin / Kabel | Terhubung ke | Catatan |
|---|---|---|
| `Relay JD-VCC` *(header 2-pin)* | `Step-Down OUT+ (5V)` | Daya koil relay 5V |
| `Relay VCC` *(sebelah `JD-VCC`)* | *kosong* | Jangan dipasang apa-apa |
| `Relay VCC` *(header `VCC/IN1/GND`)* | `ESP32 3V3` | Daya optocoupler 3.3V |
| `Relay IN1` | `ESP32 GPIO16 (RX2)` | Active-LOW (`HIGH` = mati, `LOW` = nyala) |
| `Relay GND` | `GND` bersama | Gabung `ESP32 GND` & `Step-Down OUT-` |
| `Relay COM` | `Adaptor 12V (+)` | |
| `Relay NO` | `Solenoid Koil Merah (tebal)` | Fail-secure: terkunci saat relay mati |
| `Relay NC` | *kosong* | Tidak dipakai |
| `Solenoid Koil Hitam (tebal)` | `Adaptor 12V (-)` | |
| `Dioda 1N4007` | Paralel di 2 kabel koil solenoid | **Garis putih (katoda) ke `NO` (+12V)**, polos (anoda) ke `12V (-)` |
| `Solenoid 2 Kabel Tipis` | *kosong / isolasi* | Limit switch internal, tidak dipakai |

### 3. RFID RC522 (SPI)
| Pin RC522 | ESP32 DevKit V1 | Catatan |
|---|---|---|
| `3.3V / VCC` | `3V3` | **Wajib 3.3V**, jangan 5V |
| `GND` | `GND` | |
| `SDA / SS` | `GPIO5` | |
| `SCK` | `GPIO18` | |
| `MOSI` | `GPIO23` | |
| `MISO` | `GPIO19` | |
| `RST` | `GPIO22` | |
| `IRQ` | *tidak terhubung* | |

### 4. Reed Switch & 2× LED RGB
Pasang **1 resistor `220–330 Ω`** seri pada **setiap** kaki warna LED RGB.

| Komponen | Pin Komponen | ESP32 DevKit V1 | Catatan |
|---|---|---|---|
| **Reed Switch / MC-38** | Kaki 1 / Kaki 2 | `GPIO27` / `GND` | `INPUT_PULLUP`: magnet dekat = `LOW` (`CLOSED`), jauh = `HIGH` (`OPEN`) |
| **LED Lock Status** | `R / G / B` | `GPIO13 / GPIO14 / GPIO25` | Common ke `GND` (atau `3V3` jika `RGB_COMMON_ANODE = true`) |
| **LED Network Status** | `R / G / B` | `GPIO26 / GPIO32 / GPIO33` | Common ke `GND` (atau `3V3` jika `RGB_COMMON_ANODE = true`) |

---

## Konfigurasi Privat (`include/secrets.h`)

1. Salin `include/secrets.example.h` menjadi `include/secrets.h`.
2. Isi kredensial Wi-Fi 2.4 GHz, kredensial client EMQX Cloud, dan daftar UID kartu yang diizinkan (`ALLOWED_UIDS`).
3. Jangan commit `include/secrets.h` (sudah masuk `.gitignore`).

Endpoint broker TLS (`MQTT_HOST`, port `8883`) dan `CABINET_ID` dikonfigurasi di `src/main.cpp`, sedangkan sertifikat CA ada di `include/emqxsl_ca.h`.

---

## Build & Upload Firmware ESP32

1. Buka folder proyek ini di VS Code (dengan ekstensi PlatformIO IDE).
2. Pastikan kabel `VIN` dari Step-Down dilepas saat mencolokkan USB laptop.
3. Jalankan **PlatformIO: Build** lalu **PlatformIO: Upload** (atau lewat CLI):
   ```bash
   pio run --environment esp32doit-devkit-v1
   pio run --environment esp32doit-devkit-v1 --target upload
   pio device monitor --environment esp32doit-devkit-v1
   ```
4. Buka **Serial Monitor** di **115200 baud**.

### Alur Logika Firmware & Indikator LED
- **Tap-In (`ACCESS_GRANTED`)**: kartu terdaftar di-tap saat terkunci → relay aktif atomik selama **`150 ms`** (`SOLENOID_PULSE_MS = 150`) untuk melepas pengait solenoid tanpa membuat koil panas, LED Lock berubah **hijau**.
- **Buka Pintu (`DOOR_OPEN`)**: reed switch terbuka saat sesi aktif.
- **Tutup Pintu (`DOOR_CLOSED_WAITING_FOR_TAP_OUT`)**: pintu merapat kembali → LED Lock **kuning**, timer **30 detik** (`AUTO_LOCK_DELAY_MS = 30000`) dimulai.
- **Tap-Out (`USER_TAP_OUT_LOCKED`)**: tap kartu saat pintu tertutup → sesi selesai, LED Lock **merah**. *(Jika pintu masih terbuka, sistem menolak dengan `ACCESS_DENIED` + kedip merah 1,2 detik.)*
- **Auto-Lock (`AUTO_LOCK`)**: jika 30 detik berlalu tanpa tap-out → sesi dikunci otomatis + kedip hijau 1,2 detik.
- **Pembukaan Paksa (`FORCED_OPEN` / `FORCED_OPEN_CLOSED`)**: pintu terbuka saat kabinet terkunci → alarm LED Lock **kedip merah cepat** hingga pintu ditutup kembali.
- **LED Network**: **biru** saat boot/online (kedip biru 3× saat baru terhubung MQTT), **kedip merah** saat offline.

### Format Payload MQTT
Topik publish: `cabtain/KP_G1_1_101/events`

```json
{
  "cabinet_id": "KP_G1_1_101",
  "uid": "F1:C5:BC:0A",
  "event": "ACCESS_GRANTED",
  "door_status": "CLOSED",
  "timestamp": 1796034683
}
```

---

## Menjalankan Web Dashboard (`dashboard/`)

Dashboard berjalan sebagai aplikasi full-stack lokal (**Node.js + SQLite + MQTT TLS subscriber + Server-Sent Events**).

### 1. Instalasi & Jalankan
```bash
cd dashboard
npm install
npm start
```
Untuk mode pengembangan dengan auto-reload:
```bash
cd dashboard
npm run dev
```
Setelah server berjalan, buka browser ke:
```text
http://localhost:3000
```

### 2. Menghentikan & Mereset Dashboard
- **Menghentikan server:** tekan **`Ctrl + C`** di terminal tempat `npm start` berjalan (server akan memutus koneksi MQTT dan menutup HTTP server dengan rapi).
- **Jika terminal sudah tertutup / port `3000` masih terpakai (macOS/Linux):**
  ```bash
  lsof -ti :3000 | xargs kill
  ```
- **Reset riwayat log saja:** klik tombol **"Bersihkan Log"** di pojok kanan atas tabel Audit Trail pada `http://localhost:3000` (daftar kartu & status kabinet tetap tersimpan).
- **Reset total dari nol** (hapus semua log, alarm, status kabinet, dan daftar kartu): hentikan server dulu, lalu jalankan:
  ```bash
  rm -f dashboard/data/cabtain.db*
  cd dashboard && npm start
  ```

### 3. Konfigurasi Lingkungan (Opsional)
Secara default, backend otomatis membaca `MQTT_USERNAME`, `MQTT_PASSWORD`, dan `ALLOWED_UIDS` dari `../include/secrets.h` serta sertifikat CA dari `../include/emqxsl_ca.h`.

Jika ingin menimpa konfigurasi (misalnya port server, topik, atau kredensial terpisah):
```bash
cp dashboard/.env.example dashboard/.env
```
Lalu sesuaikan nilai di `dashboard/.env`:
```env
PORT=3000
MQTT_HOST=m31f76cc.ala.asia-southeast1.emqxsl.com
MQTT_PORT=8883
MQTT_TOPIC=cabtain/#
MQTT_USERNAME=
MQTT_PASSWORD=
DB_PATH=./data/cabtain.db
```

### 4. Fitur Dashboard
- **Monitor Kabinet Real-Time**: menampilkan status `LOCKED` / `UNLOCKED` / `WAITING_TAP_OUT`, status pintu (`OPEN` / `CLOSED`), status keamanan, dan **countdown bar Auto-Lock 30 detik** secara live melalui SSE (`/api/stream`).
- **Banner Alarm Intrusi**: peringatan merah berkedip otomatis saat `FORCED_OPEN` aktif hingga `FORCED_OPEN_CLOSED` diterima.
- **Ringkasan KPI**: total event hari ini, akses diterima, akses ditolak, pembukaan paksa, dan auto-lock.
- **Audit Trail & Export CSV**: tabel log real-time yang disimpan permanen di SQLite (`dashboard/data/cabtain.db`), dilengkapi pencarian UID/nama, filter jenis event, tombol **Export CSV**, dan tombol bersihkan log.
- **Direktori Kartu RFID (`card_users`)**: memetakan UID kartu (mis. `F1:C5:BC:0A`) ke nama petugas & divisi agar log mudah dibaca.
- **Simulator Event ESP32**: tombol uji satu klik untuk mensimulasikan semua event langsung dari UI tanpa perlu hardware aktif.

### 5. Ringkasan Endpoint API Dashboard
| Method | Endpoint | Fungsi |
|---|---|---|
| `GET` | `/api/state` | Status MQTT, daftar kabinet, statistik KPI, daftar kartu, dan log terbaru |
| `GET` | `/api/logs` | Daftar access log (query: `cabinet_id`, `event`, `search`, `limit`, `offset`) |
| `GET` | `/api/logs/export.csv` | Unduh audit trail dalam format CSV |
| `GET` | `/api/stream` | Server-Sent Events (SSE) untuk update real-time ke browser |
| `POST` | `/api/cards` | Tambah / perbarui pemetaan `uid` → `owner_name` & `role` |
| `DELETE` | `/api/cards/:uid` | Hapus kartu dari direktori |
| `POST` | `/api/simulate` | Kirim event simulasi ke database & broadcast ke dashboard |
| `POST` | `/api/logs/clear` | Kosongkan tabel `access_logs` |

---

## Troubleshooting Singkat
- **Relay tidak bunyi *klik* saat tes pakai USB saja:** pastikan Adaptor 12V aktif menyuplai `5.0V` dari Step-Down ke **`JD-VCC`** (kabel `ESP32 VIN` boleh dilepas saat USB tersambung agar tetap bisa memantau Serial Monitor).
- **RFID RC522 tidak terbaca:** cek kekencangan kabel SPI (`D5`, `D18`, `D19`, `D22`, `D23`) dan pastikan daya RC522 di **`3V3`** (bukan 5V), lalu lakukan *power-cycle* penuh.
- **Solenoid tidak membuka saat relay *klik*:** pastikan mulut solenoid sedang menggigit (terkunci), cek arah garis putih **`1N4007`** menghadap ke **`NO` (+12V)**, dan pastikan Adaptor 12V minimal `1.5A–2A`.
- **Dashboard `MQTT: unconfigured`:** pastikan `include/secrets.h` atau `dashboard/.env` sudah diisi kredensial EMQX Cloud yang valid.
