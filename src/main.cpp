#include <Arduino.h>
#include <SPI.h>
#include <MFRC522.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <PubSubClient.h>
#include <time.h>
#include <cstring>

#include "secrets.h"
#include "emqxsl_ca.h"

// RC522 menggunakan SPI default ESP32: SCK=18, MISO=19, MOSI=23.
constexpr uint8_t RFID_SS_PIN = 5;
constexpr uint8_t RFID_RST_PIN = 22;

constexpr char MQTT_HOST[] = "m31f76cc.ala.asia-southeast1.emqxsl.com";
constexpr uint16_t MQTT_PORT = 8883;
constexpr char CABINET_ID[] = "KP_G1_1_101";
constexpr char MQTT_EVENT_TOPIC[] = "cabtain/KP_G1_1_101/events";
constexpr unsigned long WIFI_RETRY_INTERVAL_MS = 10000;
constexpr unsigned long MQTT_RETRY_INTERVAL_MS = 5000;

// Reed switch: satu kaki ke GPIO27, satu kaki ke GND.
// Asumsi magnet menutup kontak saat pintu tertutup (LOW).
constexpr uint8_t DOOR_SENSOR_PIN = 27;
constexpr int DOOR_OPEN_LEVEL = HIGH;
constexpr unsigned long SENSOR_DEBOUNCE_MS = 40;
constexpr unsigned long AUTO_LOCK_DELAY_MS = 30000;
constexpr unsigned long SOLENOID_PULSE_MS = 150;

// RGB lock-status LED.
constexpr uint8_t LOCK_LED_R = 13;
constexpr uint8_t LOCK_LED_G = 14;
constexpr uint8_t LOCK_LED_B = 25;

// RGB connection-status LED (biru saat boot, merah saat offline).
constexpr uint8_t CONNECTION_LED_R = 26;
constexpr uint8_t CONNECTION_LED_G = 32;
constexpr uint8_t CONNECTION_LED_B = 33;

// RGB pengganti aktuator door lock: merah=terkunci, hijau=terbuka.
constexpr uint8_t SIM_LOCK_LED_R = 16;
constexpr uint8_t SIM_LOCK_LED_G = 17;
constexpr uint8_t SIM_LOCK_LED_B = 21;

// Set true jika RGB LED yang dipakai bertipe common-anode.
constexpr bool RGB_COMMON_ANODE = false;

MFRC522 rfid(RFID_SS_PIN, RFID_RST_PIN);
WiFiClientSecure secureClient;
PubSubClient mqttClient(secureClient);

struct RgbPins
{
  uint8_t red;
  uint8_t green;
  uint8_t blue;
};

const RgbPins lockLed = {LOCK_LED_R, LOCK_LED_G, LOCK_LED_B};
const RgbPins connectionLed = {
    CONNECTION_LED_R, CONNECTION_LED_G, CONNECTION_LED_B};
const RgbPins simulatedLockLed = {
    SIM_LOCK_LED_R, SIM_LOCK_LED_G, SIM_LOCK_LED_B};

bool doorOpen = false;
bool rawDoorOpen = false;
bool unlocked = false;
bool sessionActive = false;
bool doorWasOpened = false;
bool waitingForTapOut = false;
bool forcedOpenAlarm = false;

unsigned long rawDoorChangedAt = 0;
unsigned long closedAt = 0;
unsigned long bootedAt = 0;
unsigned long deniedAt = 0;
unsigned long autoLockAnimationAt = 0;
unsigned long lastWifiAttemptAt = 0;
unsigned long lastMqttAttemptAt = 0;
unsigned long mqttConnectedAt = 0;
bool deniedAnimationActive = false;
bool autoLockAnimationActive = false;
bool timeSyncStarted = false;

void writeRgb(const RgbPins &pins, bool red, bool green, bool blue)
{
  const uint8_t on = RGB_COMMON_ANODE ? LOW : HIGH;
  const uint8_t off = RGB_COMMON_ANODE ? HIGH : LOW;
  digitalWrite(pins.red, red ? on : off);
  digitalWrite(pins.green, green ? on : off);
  digitalWrite(pins.blue, blue ? on : off);
}

void setLockIndicator(bool red, bool green, bool blue)
{
  writeRgb(lockLed, red, green, blue);
}

void setSimulatedLock(bool isUnlocked)
{
  writeRgb(simulatedLockLed, !isUnlocked, isUnlocked, false);
}

// Pulsa atomik <200ms agar durasi nyala solenoid tidak pernah molor
// meskipun koneksi Wi-Fi / MQTT sedang sibuk atau reconnect.
void pulseSolenoidUnlock()
{
  setSimulatedLock(true);
  delay(SOLENOID_PULSE_MS);
  setSimulatedLock(false);
}

bool networkCredentialsConfigured()
{
  return WIFI_SSID[0] != '\0' &&
         WIFI_PASSWORD[0] != '\0' &&
         MQTT_USERNAME[0] != '\0' &&
         MQTT_PASSWORD[0] != '\0' &&
         std::strcmp(WIFI_SSID, "YOUR_WIFI_SSID") != 0 &&
         std::strcmp(WIFI_PASSWORD, "YOUR_WIFI_PASSWORD") != 0 &&
         std::strcmp(MQTT_USERNAME, "YOUR_EMQX_USERNAME") != 0 &&
         std::strcmp(MQTT_PASSWORD, "YOUR_EMQX_PASSWORD") != 0;
}

void publishMqttEvent(const char *event, const String &uid)
{
  if (!mqttClient.connected())
  {
    Serial.println("MQTT: event tidak terkirim; broker belum terhubung.");
    return;
  }

  const time_t currentTime = time(nullptr);
  const uint32_t timestamp =
      currentTime > 1700000000 ? static_cast<uint32_t>(currentTime) : 0;

  String payload;
  payload.reserve(160);
  payload += "{\"cabinet_id\":\"";
  payload += CABINET_ID;
  payload += "\",\"uid\":";
  if (uid.length() == 0)
  {
    payload += "null";
  }
  else
  {
    payload += '\"';
    payload += uid;
    payload += '\"';
  }
  payload += ",\"event\":\"";
  payload += event;
  payload += "\",\"door_status\":\"";
  payload += doorOpen ? "OPEN" : "CLOSED";
  payload += "\",\"timestamp\":";
  payload += String(timestamp);
  payload += '}';

  if (!mqttClient.publish(MQTT_EVENT_TOPIC, payload.c_str()))
  {
    Serial.println("MQTT: publish gagal.");
    return;
  }

  Serial.print("MQTT published: ");
  Serial.println(payload);
}

void logEvent(const char *event, const String &uid = "")
{
  Serial.print("EVENT: ");
  Serial.print(event);
  if (uid.length() > 0)
  {
    Serial.print(" | UID: ");
    Serial.print(uid);
  }
  Serial.print(" | DOOR: ");
  Serial.println(doorOpen ? "OPEN" : "CLOSED");
  publishMqttEvent(event, uid);
}

String readUid()
{
  String uid;
  for (byte i = 0; i < rfid.uid.size; i++)
  {
    if (i > 0)
    {
      uid += ':';
    }
    if (rfid.uid.uidByte[i] < 0x10)
    {
      uid += '0';
    }
    uid += String(rfid.uid.uidByte[i], HEX);
  }
  uid.toUpperCase();
  return uid;
}

bool isAuthorized(const String &uid)
{
  for (size_t i = 0; i < ALLOWED_UID_COUNT; i++)
  {
    if (uid.equalsIgnoreCase(ALLOWED_UIDS[i]))
    {
      return true;
    }
  }
  return false;
}

void denyAccess(const String &uid, const char *reason)
{
  Serial.print("ACCESS_DENIED: ");
  Serial.println(reason);
  logEvent("ACCESS_DENIED", uid);
  deniedAt = millis();
  deniedAnimationActive = true;
}

void lockCabinet(const char *event)
{
  unlocked = false;
  sessionActive = false;
  doorWasOpened = false;
  waitingForTapOut = false;
  setSimulatedLock(false);
  logEvent(event);
}

void handleAuthorizedCard(const String &uid)
{
  if (!unlocked)
  {
    unlocked = true;
    sessionActive = true;
    doorWasOpened = false;
    waitingForTapOut = false;
    logEvent("ACCESS_GRANTED", uid);
    pulseSolenoidUnlock();
    return;
  }

  if (doorOpen)
  {
    denyAccess(uid, "tutup pintu sebelum tap-out");
    return;
  }

  lockCabinet("USER_TAP_OUT_LOCKED");
}

void handleDoorChange(bool nowOpen)
{
  doorOpen = nowOpen;

  if (doorOpen)
  {
    waitingForTapOut = false;
    if (unlocked && sessionActive)
    {
      doorWasOpened = true;
      logEvent("DOOR_OPEN");
    }
    else if (!unlocked)
    {
      forcedOpenAlarm = true;
      logEvent("FORCED_OPEN");
    }
    return;
  }

  if (forcedOpenAlarm)
  {
    forcedOpenAlarm = false;
    logEvent("FORCED_OPEN_CLOSED");
  }

  if (unlocked && sessionActive && doorWasOpened)
  {
    waitingForTapOut = true;
    closedAt = millis();
    logEvent("DOOR_CLOSED_WAITING_FOR_TAP_OUT");
  }
}

void updateDoorSensor()
{
  const bool rawOpen = digitalRead(DOOR_SENSOR_PIN) == DOOR_OPEN_LEVEL;
  const unsigned long now = millis();

  if (rawOpen != rawDoorOpen)
  {
    rawDoorOpen = rawOpen;
    rawDoorChangedAt = now;
  }

  if (rawDoorOpen != doorOpen &&
      now - rawDoorChangedAt >= SENSOR_DEBOUNCE_MS)
  {
    handleDoorChange(rawDoorOpen);
  }
}

void updateLockIndicator()
{
  const unsigned long now = millis();

  if (forcedOpenAlarm)
  {
    const bool flash = (now / 100) % 2 == 0;
    setLockIndicator(flash, false, false);
    return;
  }

  if (deniedAnimationActive)
  {
    const unsigned long elapsed = now - deniedAt;
    if (elapsed < 1200)
    {
      const bool flash = (elapsed / 200) % 2 == 0;
      setLockIndicator(flash, false, false);
      return;
    }
    deniedAnimationActive = false;
  }

  if (autoLockAnimationActive)
  {
    const unsigned long elapsed = now - autoLockAnimationAt;
    if (elapsed < 1200)
    {
      const bool flash = (elapsed / 200) % 2 == 0;
      setLockIndicator(false, flash, false);
      return;
    }
    autoLockAnimationActive = false;
  }

  if (waitingForTapOut)
  {
    setLockIndicator(true, true, false);
  }
  else if (unlocked)
  {
    setLockIndicator(false, true, false);
  }
  else
  {
    setLockIndicator(true, false, false);
  }
}

void updateConnectionIndicator(unsigned long now)
{
  if (mqttClient.connected())
  {
    const unsigned long elapsed = now - mqttConnectedAt;
    if (elapsed < 1800)
    {
      const bool blueOn = (elapsed / 300) % 2 == 0;
      writeRgb(connectionLed, false, false, blueOn);
    }
    else
    {
      writeRgb(connectionLed, false, false, true);
    }
    return;
  }

  if (networkCredentialsConfigured() &&
      WiFi.status() != WL_CONNECTED &&
      now - bootedAt < 15000)
  {
    writeRgb(connectionLed, false, false, true);
    return;
  }

  const bool redOn = (now / 500) % 2 == 0;
  writeRgb(connectionLed, redOn, false, false);
}

void maintainNetworkConnection()
{
  if (!networkCredentialsConfigured())
  {
    return;
  }

  const unsigned long now = millis();
  if (WiFi.status() != WL_CONNECTED)
  {
    if (now - lastWifiAttemptAt >= WIFI_RETRY_INTERVAL_MS)
    {
      lastWifiAttemptAt = now;
      Serial.println("Wi-Fi: mencoba menyambung ulang...");
      WiFi.disconnect();
      WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
    }
    return;
  }

  if (!timeSyncStarted)
  {
    configTime(0, 0, "pool.ntp.org", "time.cloudflare.com");
    timeSyncStarted = true;
  }

  if (mqttClient.connected())
  {
    mqttClient.loop();
    return;
  }

  if (now - lastMqttAttemptAt < MQTT_RETRY_INTERVAL_MS)
  {
    return;
  }
  lastMqttAttemptAt = now;

  const uint32_t chipId = static_cast<uint32_t>(ESP.getEfuseMac());
  const String clientId = "cabtain-" + String(chipId, HEX);
  Serial.print("MQTT: menghubungkan ke ");
  Serial.println(MQTT_HOST);

  if (mqttClient.connect(clientId.c_str(), MQTT_USERNAME, MQTT_PASSWORD))
  {
    mqttConnectedAt = millis();
    Serial.println("MQTT: terhubung ke EMQX Cloud.");
    logEvent("DEVICE_ONLINE");
  }
  else
  {
    Serial.print("MQTT: koneksi gagal, state=");
    Serial.println(mqttClient.state());
  }
}

void setup()
{
  Serial.begin(115200);

  pinMode(DOOR_SENSOR_PIN, INPUT_PULLUP);

  // Pastikan pin relay (GPIO16 Active-LOW) sudah HIGH sebelum jadi OUTPUT agar tidak klik saat boot.
  setSimulatedLock(false);

  const uint8_t ledPins[] = {
      LOCK_LED_R, LOCK_LED_G, LOCK_LED_B,
      CONNECTION_LED_R, CONNECTION_LED_G, CONNECTION_LED_B,
      SIM_LOCK_LED_R, SIM_LOCK_LED_G, SIM_LOCK_LED_B};
  for (uint8_t pin : ledPins)
  {
    pinMode(pin, OUTPUT);
  }

  writeRgb(connectionLed, false, false, true);
  setSimulatedLock(false);
  setLockIndicator(true, false, false);

  SPI.begin();
  rfid.PCD_Init();
  delay(4);

  const unsigned long now = millis();
  rawDoorOpen = digitalRead(DOOR_SENSOR_PIN) == DOOR_OPEN_LEVEL;
  doorOpen = rawDoorOpen;
  rawDoorChangedAt = now;
  bootedAt = now;

  Serial.println();
  Serial.println("CABTAIN - RFID, reed sensor, dan LED siap");
  Serial.println("Tempelkan kartu untuk membaca UID.");
  Serial.println("Setelah UID terbaca, masukkan UID itu ke ALLOWED_UIDS lalu upload ulang.");

  secureClient.setCACert(EMQX_CA_CERT);
  secureClient.setTimeout(5000);
  mqttClient.setServer(MQTT_HOST, MQTT_PORT);
  mqttClient.setKeepAlive(30);
  mqttClient.setSocketTimeout(5);

  if (networkCredentialsConfigured())
  {
    WiFi.mode(WIFI_STA);
    WiFi.setAutoReconnect(true);
    WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
    lastWifiAttemptAt = millis();
    Serial.println("Wi-Fi: mulai menghubungkan...");
  }
  else
  {
    Serial.println("Wi-Fi/MQTT: isi kredensial di include/secrets.h.");
  }
}

void loop()
{
  maintainNetworkConnection();
  updateDoorSensor();

  const unsigned long now = millis();
  if (waitingForTapOut &&
      now - closedAt >= AUTO_LOCK_DELAY_MS)
  {
    lockCabinet("AUTO_LOCK");
    autoLockAnimationAt = now;
    autoLockAnimationActive = true;
  }

  if (rfid.PICC_IsNewCardPresent() && rfid.PICC_ReadCardSerial())
  {
    const String uid = readUid();
    Serial.print("UID: ");
    Serial.println(uid);

    if (isAuthorized(uid))
    {
      handleAuthorizedCard(uid);
    }
    else
    {
      denyAccess(uid, "UID tidak terdaftar");
    }

    rfid.PICC_HaltA();
    rfid.PCD_StopCrypto1();
  }

  updateConnectionIndicator(millis());

  updateLockIndicator();
  delay(5);
}
