# 🗳️ Smart Voters Verification System

A secure, AI-powered voter verification system using **RFID authentication** and **eye recognition** with real-time hardware integration.

![Status](https://img.shields.io/badge/status-active-brightgreen)
![Node](https://img.shields.io/badge/node-%3E%3D18-blue)
![License](https://img.shields.io/badge/license-MIT-purple)

## ✨ Features

- **RFID Authentication** — ESP32 + MFRC522 hardware reader with auto-detection
- **Eye Recognition** — Webcam-based biometric verification (AI-powered)
- **Real-Time Dashboard** — Live terminal panel streams server & bridge logs to the web
- **Dual Storage** — Votes saved locally (JSON) + cloud (Supabase)
- **Multi-Format UID Matching** — Handles zero-padded, spaced, and raw UID formats
- **SSE + WebSocket** — Dual real-time channels for hardware ↔ web communication
- **Premium Dark UI** — Glassmorphism, micro-animations, and responsive design

## 🏗️ Architecture

```
┌──────────────┐     Serial/USB     ┌─────────────────┐
│  ESP32 +     │ ──────────────────>│  serialBridge.js │
│  MFRC522     │   RFID:622D7F5C   │  (WebSocket:8080)│
└──────────────┘                    └────────┬────────┘
                                             │ POST /rfid-scan
                                             ▼
                                    ┌─────────────────┐
                                    │   server.js      │
                                    │  (Express:3000)  │
                                    │  + Supabase DB   │
                                    └────────┬────────┘
                                             │ SSE /events
                                             ▼
                                    ┌─────────────────┐
                                    │  Web Dashboard   │
                                    │  (index.html)    │
                                    │  Live Terminal   │
                                    └─────────────────┘
```

## 🚀 Quick Start

### Prerequisites
- **Node.js** ≥ 18
- **Supabase** account (free tier works)
- **ESP32 + MFRC522** RFID reader (optional — web simulation available)

### 1. Clone & Install

```bash
git clone https://github.com/YOUR_USERNAME/smart-voter-verification.git
cd smart-voter-verification
npm install
```

### 2. Configure Environment

Create a `.env` file:

```env
SUPABASE_URL=https://your-project.supabase.co
SUPABASE_KEY=your-anon-key
```

### 3. Setup Database

Run the database setup script to create required tables in Supabase:

```bash
node setup-database.js
```

### 4. Run

```bash
node start.js
```

This launches both the Express server (port 3000) and the serial bridge (port 8080).

Open **http://localhost:3000** in your browser.

### 5. Test

Use the **Quick Scan** buttons on the web interface to test with registered RFID tags, or scan a physical card on the ESP32 reader.

## 📁 Project Structure

```
├── server.js           # Express API server + Supabase + SSE
├── serialBridge.js     # ESP32 serial port → WebSocket bridge
├── start.js            # Launcher (runs both concurrently)
├── setup-database.js   # Supabase table creation script
├── eye_recognition.py  # Python eye verification (OpenCV)
├── public/
│   ├── index.html      # Main web interface
│   ├── app.js          # Frontend logic (SSE, WebSocket, UI)
│   └── style.css       # Premium dark theme CSS
├── rfid_reader/
│   └── rfid_reader.ino # ESP32 Arduino sketch
├── .env                # Environment variables (not tracked)
├── votes.json          # Local vote storage (not tracked)
└── package.json        # Node.js dependencies
```

## 🔧 ESP32 Wiring

| ESP32 Pin | MFRC522 Pin |
|-----------|-------------|
| 3.3V      | VCC         |
| GND       | GND         |
| GPIO 5    | SDA (SS)    |
| GPIO 18   | SCK         |
| GPIO 23   | MOSI        |
| GPIO 19   | MISO        |
| GPIO 22   | RST         |

Flash `rfid_reader/rfid_reader.ino` using Arduino IDE with the **MFRC522** library installed.

## 🛡️ API Endpoints

| Method | Endpoint        | Description                    |
|--------|-----------------|--------------------------------|
| POST   | `/rfid-scan`    | Hardware RFID scan submission  |
| POST   | `/verify-rfid`  | Manual RFID verification       |
| POST   | `/verify-eye`   | Eye scan result submission     |
| POST   | `/vote`         | Cast a vote                    |
| POST   | `/reset-voter`  | Reset voter status (testing)   |
| GET    | `/events`       | SSE stream (real-time updates) |
| GET    | `/health`       | Server health check            |
| GET    | `/results`      | Vote tally                     |

## 📜 License

MIT
