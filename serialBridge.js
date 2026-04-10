/*
 * ═══════════════════════════════════════════════
 *  SMART VOTERS VERIFICATION SYSTEM — Serial Bridge
 *  Reads RFID from ESP32 → Sends to Web App via WebSocket
 * ═══════════════════════════════════════════════
 *
 *  Usage:
 *    node serialBridge.js             (auto-detect COM port)
 *    node serialBridge.js COM3        (specify port)
 *    node serialBridge.js /dev/ttyUSB0
 */

const { SerialPort } = require("serialport");
const { ReadlineParser } = require("serialport");
const WebSocket = require("ws");
const http = require("http");

// ─── Configuration ───
const BAUD_RATE = 115200;
const WS_PORT = 8080;
const SERVER_URL = "http://127.0.0.1:3000";

// ─── Colors for terminal output ───
const colors = {
  reset: "\x1b[0m",
  bright: "\x1b[1m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  cyan: "\x1b[36m",
  red: "\x1b[31m",
  magenta: "\x1b[35m",
  dim: "\x1b[2m",
};

function log(icon, msg, color = "") {
  const timestamp = new Date().toLocaleTimeString();
  console.log(`${colors.dim}[${timestamp}]${colors.reset} ${color}${icon}${colors.reset} ${msg}`);

  // Forward to server's /terminal-log so it appears in the web terminal panel
  const level = color === colors.red ? 'error' : (color === colors.yellow ? 'warn' : 'info');
  forwardLogToServer(level, `${icon} ${msg}`);
}

// ─── Fire-and-forget log forwarding to server SSE ───
function forwardLogToServer(level, message) {
  fetch(`${SERVER_URL}/terminal-log`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ level, message, source: 'bridge' }),
  }).catch(() => { /* server may not be up yet — ignore */ });
}

// ─── Auto-detect ESP32 serial port ───
async function findESP32Port() {
  const ports = await SerialPort.list();

  log("🔍", "Scanning serial ports...", colors.cyan);

  if (ports.length === 0) {
    log("❌", "No serial ports found! Is the ESP32 connected?", colors.red);
    return null;
  }

  // Display all available ports
  ports.forEach((port) => {
    const info = [
      port.path,
      port.manufacturer || "",
      port.vendorId ? `VID:${port.vendorId}` : "",
      port.productId ? `PID:${port.productId}` : "",
    ]
      .filter(Boolean)
      .join(" | ");
    log("  📌", info, colors.dim);
  });

  // Try to find ESP32 / CP210x / CH340 / FTDI
  const espPort = ports.find(
    (p) =>
      (p.manufacturer && /silicon|cp210|ch340|ftdi|espressif|wch/i.test(p.manufacturer)) ||
      (p.vendorId && /10c4|1a86|0403|303a/i.test(p.vendorId))
  );

  if (espPort) {
    log("✅", `Auto-detected ESP32 on ${espPort.path}`, colors.green);
    return espPort.path;
  }

  // Fallback: use the first available port
  log("⚠️", `Could not auto-detect ESP32. Using first port: ${ports[0].path}`, colors.yellow);
  return ports[0].path;
}

// ─── WebSocket Server ───
let wsClients = [];

function startWebSocketServer() {
  return new Promise((resolve, reject) => {
    const wss = new WebSocket.Server({ port: WS_PORT });

    wss.on("error", async (err) => {
      if (err.code === "EADDRINUSE") {
        log("⚠️", `Port ${WS_PORT} is in use. Attempting to free it...`, colors.yellow);
        try {
          // Kill the process using port 8080
          const { execSync } = require("child_process");
          const result = execSync(`netstat -ano | findstr :${WS_PORT} | findstr LISTENING`, { encoding: "utf-8" });
          const pid = result.trim().split(/\s+/).pop();
          if (pid && pid !== "0") {
            execSync(`taskkill /PID ${pid} /F`, { encoding: "utf-8" });
            log("✅", `Killed old process (PID: ${pid})`, colors.green);
          }
        } catch (e) {
          // Ignore errors in cleanup
        }
        // Retry after a short delay
        setTimeout(() => {
          log("🔄", "Retrying WebSocket server...", colors.cyan);
          startWebSocketServer().then(resolve).catch(reject);
        }, 1000);
        return;
      }
      log("❌", `WebSocket server error: ${err.message}`, colors.red);
      reject(err);
    });

    wss.on("listening", () => {
      log("🌐", `WebSocket server running on ws://localhost:${WS_PORT}`, colors.cyan);
      resolve(wss);
    });

    wss.on("connection", (ws) => {
      wsClients.push(ws);
      log("🌐", `Web client connected (${wsClients.length} total)`, colors.green);

      ws.send(JSON.stringify({ type: "connected", message: "Serial bridge connected" }));

      ws.on("close", () => {
        wsClients = wsClients.filter((c) => c !== ws);
        log("🌐", `Web client disconnected (${wsClients.length} remaining)`, colors.yellow);
      });

      ws.on("error", (err) => {
        log("❌", `WebSocket error: ${err.message}`, colors.red);
      });
    });
  });
}

// ─── Broadcast to all web clients ───
function broadcast(data) {
  const message = JSON.stringify(data);
  wsClients.forEach((ws) => {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(message);
    }
  });
}

// ─── Forward UID to the voting server API ───
async function forwardToServer(uid) {
  // Retry up to 2 times in case server is briefly busy
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 5000);

      const response = await fetch(`${SERVER_URL}/rfid-scan`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ uid }),
        signal: controller.signal,
      });
      clearTimeout(timeout);
      const data = await response.json();
      log("📡", `Server response: ${data.status} — ${data.message || ""}`, colors.cyan);
      return data;
    } catch (err) {
      if (attempt < 2) {
        log("⚠️", `Server attempt ${attempt} failed, retrying...`, colors.yellow);
        await new Promise((r) => setTimeout(r, 500));
      } else {
        log("❌", `Server connection failed: ${err.message}`, colors.red);
        log("💡", `Make sure server is running: node server.js`, colors.yellow);
        return { status: "error", message: err.message };
      }
    }
  }
}

// ─── Check if server is reachable ───
async function checkServerConnection() {
  for (let i = 1; i <= 3; i++) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 3000);
      const res = await fetch(`${SERVER_URL}/health`, { signal: controller.signal });
      clearTimeout(timeout);
      const data = await res.json();
      if (data.status === "ok") {
        log("✅", `Server connected (uptime: ${Math.round(data.uptime)}s)`, colors.green);
        return true;
      }
    } catch (e) {
      log("⚠️", `Server check attempt ${i}/3 failed...`, colors.yellow);
      if (i < 3) await new Promise((r) => setTimeout(r, 1000));
    }
  }
  log("❌", `Cannot reach server at ${SERVER_URL}`, colors.red);
  log("💡", `Start the server first: node server.js`, colors.yellow);
  return false;
}

// ─── Main ───
async function main() {
  console.log("\n" + "═".repeat(52));
  console.log(`${colors.bright}${colors.cyan}  🗳️  SMART VOTERS VERIFICATION SYSTEM — Serial Bridge${colors.reset}`);
  console.log("═".repeat(52) + "\n");

  // Check server connection first
  const serverOk = await checkServerConnection();
  if (!serverOk) {
    log("⚠️", "Continuing anyway — will retry when cards are scanned", colors.yellow);
  }

  // Start WebSocket server
  await startWebSocketServer();

  // Determine serial port
  const portArg = process.argv[2];
  let portPath;

  if (portArg) {
    portPath = portArg;
    log("📌", `Using specified port: ${portPath}`, colors.cyan);
  } else {
    portPath = await findESP32Port();
  }

  if (!portPath) {
    log("❌", "No serial port available. Exiting.", colors.red);
    console.log(`\n${colors.yellow}💡 Tip: Connect your ESP32 via USB, then run:${colors.reset}`);
    console.log(`   node serialBridge.js COM3\n`);
    process.exit(1);
  }

  // Open serial port
  log("🔌", `Opening serial port ${portPath} at ${BAUD_RATE} baud...`, colors.cyan);

  const port = new SerialPort({
    path: portPath,
    baudRate: BAUD_RATE,
    autoOpen: false,
  });

  const parser = port.pipe(new ReadlineParser({ delimiter: "\r\n" }));

  // ─── Serial port events ───
  port.on("open", () => {
    log("✅", `Serial port ${portPath} opened successfully`, colors.green);
    log("📡", "Waiting for RFID card scans...\n", colors.magenta);
    broadcast({ type: "serial_connected", port: portPath });
  });

  port.on("error", (err) => {
    log("❌", `Serial port error: ${err.message}`, colors.red);
    broadcast({ type: "serial_error", message: err.message });
  });

  port.on("close", () => {
    log("⚠️", "Serial port closed", colors.yellow);
    broadcast({ type: "serial_disconnected" });
  });

  // ─── Parse incoming serial data ───
  parser.on("data", async (line) => {
    line = line.trim();

    // Skip empty lines
    if (!line) return;

    // ─── RFID UID detected ───
    // Supports "RFID:xxxx", "UID: xxxx", and "Card UID: xx xx xx" formats
    if (line.startsWith("RFID:") || line.startsWith("UID:") || line.includes("Card UID:")) {
      let uid;
      if (line.startsWith("RFID:")) {
        uid = line.substring(5).trim();
      } else if (line.startsWith("UID:")) {
        uid = line.substring(4).trim();
      } else {
        // Extract UID from "-> Card UID: 62 2D 7F 5C" format
        uid = line.substring(line.indexOf("Card UID:") + 9).trim();
      }
      log("💳", `${colors.bright}RFID Card Detected: ${uid}${colors.reset}`, colors.green);

      // Broadcast to web clients
      broadcast({ type: "rfid_scan", uid: uid, timestamp: Date.now() });

      // Forward to voting server
      const result = await forwardToServer(uid);
      broadcast({
        type: "rfid_result",
        uid: uid,
        ...result,
      });
    }
    // ─── Card type info ───
    else if (line.startsWith("TYPE:")) {
      log("ℹ️", `Card type: ${line.substring(5)}`, colors.dim);
    }
    // ─── Ready message ───
    else if (line.startsWith("READY:")) {
      log("✅", line.substring(6), colors.green);
      broadcast({ type: "reader_ready", message: line.substring(6) });
    }
    // ─── Error from ESP32 ───
    else if (line.startsWith("ERROR:")) {
      log("❌", line.substring(6), colors.red);
      broadcast({ type: "reader_error", message: line.substring(6) });
    }
    // ─── Other serial output ───
    else {
      log("📟", line, colors.dim);
    }
  });

  // ─── Open the port ───
  port.open((err) => {
    if (err) {
      log("❌", `Failed to open port: ${err.message}`, colors.red);
      console.log(`\n${colors.yellow}💡 Troubleshooting:${colors.reset}`);
      console.log("   1. Is the ESP32 connected via USB?");
      console.log("   2. Is the Arduino Serial Monitor closed?");
      console.log("   3. Try a different COM port:");
      console.log("      node serialBridge.js COM4\n");
      process.exit(1);
    }
  });

  // ─── Graceful shutdown ───
  process.on("SIGINT", () => {
    log("🛑", "Shutting down...", colors.yellow);
    port.close();
    process.exit(0);
  });
}

main();
