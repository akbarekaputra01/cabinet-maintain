#pragma once

// Salin menjadi secrets.h, lalu isi nilainya. Jangan commit secrets.h.
constexpr char WIFI_SSID[] = "YOUR_2_4_GHZ_WIFI_SSID";
constexpr char WIFI_PASSWORD[] = "YOUR_WIFI_PASSWORD";
constexpr char MQTT_USERNAME[] = "YOUR_EMQX_USERNAME";
constexpr char MQTT_PASSWORD[] = "YOUR_EMQX_PASSWORD";

// UID format seperti AA:BB:CC:DD; tambahkan item untuk kartu lainnya.
const char *const ALLOWED_UIDS[] = {
    "REPLACE_WITH_CARD_UID"};
constexpr size_t ALLOWED_UID_COUNT = sizeof(ALLOWED_UIDS) / sizeof(ALLOWED_UIDS[0]);
