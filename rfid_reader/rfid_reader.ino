/*
 * ═══════════════════════════════════════════════
 *  SMART VOTERS VERIFICATION SYSTEM — ESP32 RFID Reader
 *  Hardware: ESP32 + MFRC522 RFID Module
 * ═══════════════════════════════════════════════
 *
 *  Wiring (ESP32 → MFRC522):
 *    3.3V  → VCC
 *    GND   → GND
 *    GPIO5 → SDA (SS)
 *    GPIO18→ SCK
 *    GPIO23→ MOSI
 *    GPIO19→ MISO
 *    GPIO22→ RST
 *
 *  Output Format (via Serial at 115200 baud):
 *    READY:<message>      — Reader initialized
 *    RFID:<HEX_UID>       — Card UID detected (e.g., RFID:622D7F5C)
 *    TYPE:<card_type>     — PICC card type
 *    ERROR:<message>      — Error occurred
 *
 *  The Node.js serialBridge.js reads these messages
 *  and forwards them to the voting web app in real time.
 *
 *  Required Library: MFRC522 by GithubCommunity
 *    Install via Arduino IDE: Sketch → Include Library → Manage Libraries → Search "MFRC522"
 */

#include <SPI.h>
#include <MFRC522.h>

// ─── Pin Definitions ───
// Change these if your wiring is different
#define SS_PIN   5    // SDA / Chip Select
#define RST_PIN  22   // Reset

// ─── LED Pin for visual feedback (optional, use built-in LED) ───
#define LED_PIN  2    // Built-in LED on most ESP32 boards

// ─── Configuration ───
#define BAUD_RATE     115200
#define SCAN_COOLDOWN 2000  // ms between accepting the same card again
#define READ_INTERVAL 100   // ms between card check attempts

MFRC522 rfid(SS_PIN, RST_PIN);

// ─── Track last scanned UID to prevent rapid duplicate reads ───
byte lastUID[10];
byte lastUIDSize = 0;
unsigned long lastScanTime = 0;

// ─── LED blink helper ───
void blinkLED(int times, int delayMs) {
  for (int i = 0; i < times; i++) {
    digitalWrite(LED_PIN, HIGH);
    delay(delayMs);
    digitalWrite(LED_PIN, LOW);
    if (i < times - 1) delay(delayMs);
  }
}

void setup() {
  // Initialize LED
  pinMode(LED_PIN, OUTPUT);
  digitalWrite(LED_PIN, LOW);

  // Initialize Serial
  Serial.begin(BAUD_RATE);

  // Wait for serial connection (important for some boards)
  unsigned long serialWait = millis();
  while (!Serial && (millis() - serialWait < 3000)) {
    delay(10);
  }

  // Initialize SPI bus
  SPI.begin();

  // Initialize MFRC522
  rfid.PCD_Init();

  // Small delay for the reader to stabilize
  delay(100);

  // ─── Self-test: check if the reader is connected ───
  byte version = rfid.PCD_ReadRegister(MFRC522::VersionReg);

  if (version == 0x00 || version == 0xFF) {
    Serial.println("ERROR:MFRC522 not detected! Check wiring.");
    Serial.println("ERROR:Expected VCC=3.3V, SDA=GPIO5, SCK=GPIO18, MOSI=GPIO23, MISO=GPIO19, RST=GPIO22");

    // Blink LED rapidly to indicate error
    while (true) {
      blinkLED(5, 100);
      delay(1000);
    }
  }

  // Set antenna gain to maximum for better read range
  rfid.PCD_SetAntennaGain(rfid.RxGain_max);

  // Output initialization info
  Serial.println("READY:RFID reader initialized — Smart Voters Verification System");
  Serial.print("READY:MFRC522 firmware v0x");
  Serial.println(version, HEX);
  Serial.println("READY:Waiting for RFID card...");

  // Success blink
  blinkLED(3, 150);
}

void loop() {
  // ─── Check for new card ───
  if (!rfid.PICC_IsNewCardPresent()) {
    delay(READ_INTERVAL);
    return;
  }

  // ─── Try to read the card serial ───
  if (!rfid.PICC_ReadCardSerial()) {
    return;
  }

  // ─── Cooldown: prevent re-reading same card too quickly ───
  unsigned long now = millis();
  if (isSameUID() && (now - lastScanTime < SCAN_COOLDOWN)) {
    rfid.PICC_HaltA();
    rfid.PCD_StopCrypto1();
    return;
  }

  // ─── Save current UID and timestamp ───
  saveLastUID();
  lastScanTime = now;

  // ─── Build UID hex string (no spaces, uppercase) ───
  String uidString = "";
  for (byte i = 0; i < rfid.uid.size; i++) {
    if (rfid.uid.uidByte[i] < 0x10) {
      uidString += "0";  // Leading zero for single hex digits
    }
    uidString += String(rfid.uid.uidByte[i], HEX);
  }
  uidString.toUpperCase();

  // ─── Send UID with RFID: prefix for reliable parsing ───
  Serial.print("RFID:");
  Serial.println(uidString);

  // ─── Send card type info ───
  MFRC522::PICC_Type piccType = rfid.PICC_GetType(rfid.uid.sak);
  Serial.print("TYPE:");
  Serial.println(rfid.PICC_GetTypeName(piccType));

  // ─── Visual feedback: blink LED once ───
  blinkLED(1, 200);

  // ─── Halt card and stop crypto ───
  rfid.PICC_HaltA();
  rfid.PCD_StopCrypto1();
}

// ─── Helper: Check if current card matches last scanned ───
bool isSameUID() {
  if (rfid.uid.size != lastUIDSize) return false;
  for (byte i = 0; i < rfid.uid.size; i++) {
    if (rfid.uid.uidByte[i] != lastUID[i]) return false;
  }
  return true;
}

// ─── Helper: Save current UID for duplicate detection ───
void saveLastUID() {
  lastUIDSize = rfid.uid.size;
  for (byte i = 0; i < rfid.uid.size; i++) {
    lastUID[i] = rfid.uid.uidByte[i];
  }
}
