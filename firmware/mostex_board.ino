/*
 * MosTex — прошивка электронной доски (ESP32 / ESP8266).
 *
 * Доска подключается к Wi-Fi и отдаёт HTTP API:
 *   GET  /api/ping    -> {"ok":true,"id":"...","name":"..."}
 *   GET  /api/status  -> {"id","name","power","uptime","ip"}
 *   POST /api/power   {"state":true|false} -> {"ok":true,"power":bool}
 *
 * Приложение на телефоне находит доски сканированием сети и выключает/включает их.
 *
 * Настройка: заполните SSID и PASS вашей Wi-Fi сети ниже.
 * Питание доски управляется через реле/транзистор на пине RELAY_PIN
 * (или просто логическим состоянием — если доска только отображает статус).
 */

#include <Arduino.h>
#include <ArduinoJson.h>

#ifdef ESP8266
  #include <ESP8266WiFi.h>
  #include <ESP8266WebServer.h>
  #include <ESP8266mDNS.h>
  typedef ESP8266WebServer SimpleWebServer;
#else // ESP32
  #include <WiFi.h>
  #include <WebServer.h>
  #include <ESPmDNS.h>
  typedef WebServer SimpleWebServer;
#endif

// ---------- Настройки ----------
const char* WIFI_SSID = "YOUR_WIFI_SSID";   // <-- впишите свою сеть
const char* WIFI_PASS = "YOUR_WIFI_PASS";   // <-- впишите пароль
const char* BOARD_NAME = "Доска 1";         // <-- имя доски в приложении
const char* BOARD_ID   = "mostex-001";      // <-- уникальный ID доски
const int   RELAY_PIN  = 5;                 // GPIO5 (D1) — реле питания
const bool  RELAY_ACTIVE_LOW = true;        // true: реле срабатывает от LOW
const int   HTTP_PORT  = 80;

// ---------- Состояние ----------
SimpleWebServer server(HTTP_PORT);
bool boardPower = true;
unsigned long bootTime = 0;

// ---------- Утилиты ----------
void sendJson(int code, const String& body) {
  server.sendHeader("Access-Control-Allow-Origin", "*");
  server.sendHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  server.sendHeader("Access-Control-Allow-Headers", "Content-Type");
  server.send(code, "application/json", body);
}

void applyPower() {
  bool level = RELAY_ACTIVE_LOW ? !boardPower : boardPower;
  digitalWrite(RELAY_PIN, level ? HIGH : LOW);
}

String statusJson() {
  StaticJsonDocument<256> doc;
  doc["id"] = BOARD_ID;
  doc["name"] = BOARD_NAME;
  doc["power"] = boardPower;
  doc["uptime"] = (long)((millis() - bootTime) / 1000);
  doc["ip"] = WiFi.localIP().toString();
  String out;
  serializeJson(doc, out);
  return out;
}

// ---------- Обработчики API ----------
void handlePing() {
  StaticJsonDocument<128> doc;
  doc["ok"] = true;
  doc["id"] = BOARD_ID;
  doc["name"] = BOARD_NAME;
  String out; serializeJson(doc, out);
  sendJson(200, out);
}

void handleStatus() { sendJson(200, statusJson()); }

void handlePower() {
  if (server.method() == HTTP_METHOD_OPTIONS) { sendJson(204, ""); return; }
  StaticJsonDocument<128> doc;
  DeserializationError err = deserializeJson(doc, server.arg("plain"));
  if (err || !doc.containsKey("state") || !doc["state"].is<bool>()) {
    sendJson(400, "{\"ok\":false,\"error\":\"state must be boolean\"}");
    return;
  }
  boardPower = doc["state"].as<bool>();
  applyPower();
  StaticJsonDocument<64> resp;
  resp["ok"] = true;
  resp["power"] = boardPower;
  String out; serializeJson(resp, out);
  sendJson(200, out);
}

void handleNotFound() { sendJson(404, "{\"ok\":false,\"error\":\"not found\"}"); }

// ---------- Wi-Fi ----------
void connectWiFi() {
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  Serial.print("Подключение к Wi-Fi ");
  Serial.println(WIFI_SSID);
  int tries = 0;
  while (WiFi.status() != WL_CONNECTED && tries < 60) {
    delay(500);
    Serial.print(".");
    tries++;
  }
  if (WiFi.status() == WL_CONNECTED) {
    Serial.println();
    Serial.print("Подключено! IP: ");
    Serial.println(WiFi.localIP());
  } else {
    Serial.println("\nНе удалось подключиться. Перезагрузка через 10 сек…");
    delay(10000);
    ESP.restart();
  }
}

void setup() {
  Serial.begin(115200);
  bootTime = millis();
  pinMode(RELAY_PIN, OUTPUT);
  applyPower();

  connectWiFi();

  // mDNS: доска видна как mostex-001.local
  if (MDNS.begin(BOARD_ID)) {
    MDNS.addService("http", "tcp", HTTP_PORT);
  }

  server.on("/api/ping",   HTTP_GET,  handlePing);
  server.on("/api/status", HTTP_GET,  handleStatus);
  server.on("/api/power",  HTTP_POST, handlePower);
  server.on("/api/power",  HTTP_OPTIONS, handlePower);
  server.onNotFound(handleNotFound);
  server.begin();
  Serial.println("MosTex board ready: " + String(BOARD_NAME));
}

void loop() {
  server.handleClient();
#ifdef ESP8266
  MDNS.update();
#endif
}
