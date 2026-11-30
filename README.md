# CABTAIN - Cabinet Maintain

Firmware PlatformIO untuk prototipe kontrol akses kabinet berbasis ESP32 DevKit V1,
RC522 RFID, reed switch, tiga LED RGB, dan broker MQTT EMQX Cloud.

> **Prototype only:** RFID UID-only authentication is not suitable as the sole
> security control for a production cabinet; card UIDs can be copied. The current
> firmware also does not buffer MQTT events when the network is unavailable.

## Requirements

- VS Code with the PlatformIO IDE extension
- ESP32 DOIT DevKit V1
- RC522 RFID reader and compatible card/tag
- Magnetic reed switch and magnet
- Three RGB LEDs; one simulates the door-lock actuator
- Resistors (220-330 ohm) for each RGB color channel
- 2.4 GHz Wi-Fi and an EMQX Cloud Serverless deployment

## Configure private values

1. Copy `include/secrets.example.h` to `include/secrets.h`.
2. Set the Wi-Fi SSID/password, EMQX client username/password, and authorized card
   UID in `include/secrets.h`.
3. Keep `include/secrets.h` private. It is excluded by `.gitignore`.

The EMQX endpoint and TLS port are configured in `src/main.cpp`; the public CA
certificate is in `include/emqxsl_ca.h`. Create MQTT credentials in the EMQX
deployment's client authentication settings. Do not commit passwords, Wi-Fi
credentials, or authorized card UIDs.

## Wiring

### RC522 (SPI)

| RC522 | ESP32 DevKit V1 |
|---|---|
| 3.3V / VCC | 3V3 |
| GND | GND |
| SDA / SS | GPIO5 |
| SCK | GPIO18 |
| MOSI | GPIO23 |
| MISO | GPIO19 |
| RST | GPIO22 |
| IRQ | Not connected |

Power the RC522 from **3.3 V**, not 5 V. On this module, `SDA` is used as SPI
chip-select (SS).

### Reed switch

Connect one reed-switch lead to GPIO27 and the other to GND. The firmware uses
`INPUT_PULLUP` and assumes the contact closes when the magnet is near:

- Magnet near / contact closed / GPIO LOW: door `CLOSED`
- Magnet away / contact open / GPIO HIGH: door `OPEN`

The reed switch must be a dry contact. Never connect 12 V to an ESP32 GPIO.

### RGB LEDs

Use one 220-330 ohm resistor in series with **each** color channel.

| LED | Red | Green | Blue |
|---|---:|---:|---:|
| Lock status | GPIO13 | GPIO14 | GPIO25 |
| Network status | GPIO26 | GPIO32 | GPIO33 |
| Lock actuator simulation | GPIO16 | GPIO17 | GPIO21 |

For common-cathode RGB LEDs, connect the common pin to GND. For common-anode
LEDs, connect common to 3V3 and set `RGB_COMMON_ANODE` to `true` in `src/main.cpp`.
Confirm the LED pinout before wiring; RGB lead order varies by part.

The third RGB LED is only a visual lock simulation (red = locked, green =
unlocked). It does not drive a solenoid. Never connect a solenoid directly to an
ESP32 GPIO.

## Build, upload, and monitor

1. Open this directory in VS Code.
2. Run **PlatformIO: Build**.
3. Connect the ESP32 and run **PlatformIO: Upload**.
4. Open **PlatformIO: Serial Monitor** at 115200 baud.

The firmware publishes events to:

```text
cabtain/KP_G1_1_101/events
```

Subscribe in MQTTX to `cabtain/#` using the same EMQX hostname, TLS port 8883,
and client credentials. Expected events include `DEVICE_ONLINE`,
`ACCESS_GRANTED`, `ACCESS_DENIED`, `DOOR_OPEN`, `DOOR_CLOSED_WAITING_FOR_TAP_OUT`,
`USER_TAP_OUT_LOCKED`, `AUTO_LOCK`, and `FORCED_OPEN`.

The network LED shows blue during startup/connection, flashes blue three times
after MQTT connects, and flashes red while offline. The lock LED follows the
proposal's locked, granted, denied, forced-open, waiting-for-tap-out, and
auto-lock states.
