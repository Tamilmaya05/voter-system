/*
 * ═══════════════════════════════════════════════
 *  SMART VOTERS VERIFICATION SYSTEM — Launcher
 *  Starts both server.js and serialBridge.js together
 * ═══════════════════════════════════════════════
 *
 *  Usage:  node start.js
 */

const { spawn } = require("child_process");
const path = require("path");

const colors = {
  reset: "\x1b[0m",
  bright: "\x1b[1m",
  green: "\x1b[32m",
  cyan: "\x1b[36m",
  yellow: "\x1b[33m",
  red: "\x1b[31m",
  magenta: "\x1b[35m",
  dim: "\x1b[2m",
};

console.log("\n" + "═".repeat(56));
console.log(`${colors.bright}${colors.cyan}  🗳️  SMART VOTERS VERIFICATION SYSTEM — Launcher${colors.reset}`);
console.log("═".repeat(56) + "\n");

// ─── Start the Express server first ───
console.log(`${colors.green}▶ Starting server.js...${colors.reset}\n`);

const server = spawn("node", ["server.js"], {
  cwd: __dirname,
  stdio: ["inherit", "pipe", "pipe"],
});

server.stdout.on("data", (data) => {
  const lines = data.toString().split("\n");
  lines.forEach((line) => {
    if (line.trim()) console.log(`${colors.cyan}[SERVER]${colors.reset} ${line}`);
  });
});

server.stderr.on("data", (data) => {
  const lines = data.toString().split("\n");
  lines.forEach((line) => {
    if (line.trim()) console.log(`${colors.red}[SERVER]${colors.reset} ${line}`);
  });
});

server.on("error", (err) => {
  console.error(`${colors.red}❌ Failed to start server: ${err.message}${colors.reset}`);
  process.exit(1);
});

server.on("exit", (code) => {
  console.log(`${colors.yellow}⚠️  Server exited with code ${code}${colors.reset}`);
  // Kill the bridge too if the server dies
  if (bridge && !bridge.killed) bridge.kill();
  process.exit(code || 1);
});

// ─── Wait 2 seconds for server to initialize, then start serial bridge ───
let bridge;

setTimeout(() => {
  console.log(`\n${colors.green}▶ Starting serialBridge.js...${colors.reset}\n`);

  bridge = spawn("node", ["serialBridge.js"], {
    cwd: __dirname,
    stdio: ["inherit", "pipe", "pipe"],
  });

  bridge.stdout.on("data", (data) => {
    const lines = data.toString().split("\n");
    lines.forEach((line) => {
      if (line.trim()) console.log(`${colors.magenta}[BRIDGE]${colors.reset} ${line}`);
    });
  });

  bridge.stderr.on("data", (data) => {
    const lines = data.toString().split("\n");
    lines.forEach((line) => {
      if (line.trim()) console.log(`${colors.red}[BRIDGE]${colors.reset} ${line}`);
    });
  });

  bridge.on("error", (err) => {
    console.error(`${colors.red}❌ Failed to start serial bridge: ${err.message}${colors.reset}`);
  });

  bridge.on("exit", (code) => {
    console.log(`${colors.yellow}⚠️  Serial bridge exited with code ${code}${colors.reset}`);
  });
}, 2000);

// ─── Graceful shutdown: kill both on Ctrl+C ───
process.on("SIGINT", () => {
  console.log(`\n${colors.yellow}🛑 Shutting down all services...${colors.reset}`);
  if (server && !server.killed) server.kill();
  if (bridge && !bridge.killed) bridge.kill();
  process.exit(0);
});

// Keep the launcher alive
process.on("uncaughtException", (err) => {
  console.error(`${colors.red}Launcher error: ${err.message}${colors.reset}`);
});
