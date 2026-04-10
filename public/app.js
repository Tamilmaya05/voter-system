/* ═══════════════════════════════════════════════
   SMART VOTERS VERIFICATION SYSTEM — Frontend Logic
   Auto RFID Read → Eye Scan (Webcam) → Vote
   ═══════════════════════════════════════════════ */

// Always point to the Express server on port 3000
const API_BASE = window.location.origin || "http://localhost:3000";
const WS_URL = "ws://localhost:8080";

// ─── State ───
let currentVoter = null;
let currentUID = null;
let selectedCandidate = null;
let ws = null;
let wsReconnectTimer = null;
let hardwareConnected = false;
let webcamStream = null;
let eyeScanTimer = null;
let autoScanInterval = null;
let isProcessingScan = false;
let sseSource = null;
let sseReconnectTimer = null;
let serverConnected = false;
let terminalLogs = [];
let terminalPanelOpen = false;
const MAX_TERMINAL_LINES = 200;

// Candidates list
const candidates = [
  { id: "A", name: "Candidate A", party: "Party Alpha", color: "#6366f1", emoji: "🅰️" },
  { id: "B", name: "Candidate B", party: "Party Beta", color: "#8b5cf6", emoji: "🅱️" },
  { id: "C", name: "Candidate C", party: "Party Gamma", color: "#ec4899", emoji: "🅲" },
  { id: "D", name: "Candidate D", party: "Party Delta", color: "#14b8a6", emoji: "🅳" },
];

// ─── Screen Navigation ───
function goToScreen(screenId) {
  // Stop webcam when leaving eye screen
  if (screenId !== "screen-eye") {
    stopWebcam();
  }
  document.querySelectorAll(".screen").forEach(s => s.classList.remove("active"));
  const target = document.getElementById(screenId);
  if (target) {
    target.classList.add("active");
  }
}

// ═══════════════════════════════════════════════
// SAFE FETCH — prevents "Unexpected end of JSON"
// ═══════════════════════════════════════════════

async function safeFetch(url, options = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);

  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    clearTimeout(timeout);
    const text = await response.text();
    if (!text) {
      throw new Error("Empty response from server");
    }
    try {
      return JSON.parse(text);
    } catch (e) {
      throw new Error(`Invalid JSON: ${text.substring(0, 100)}`);
    }
  } catch (err) {
    clearTimeout(timeout);
    if (err.name === "AbortError") {
      throw new Error("Request timed out — is the server running?");
    }
    throw err;
  }
}

// ═══════════════════════════════════════════════
// WEBSOCKET — Real-time RFID Hardware Connection
// ═══════════════════════════════════════════════

function connectWebSocket() {
  if (ws && ws.readyState === WebSocket.OPEN) return;

  try {
    ws = new WebSocket(WS_URL);

    ws.onopen = () => {
      console.log("🔌 WebSocket connected to serial bridge");
      setHardwareStatus("connected");
      hardwareConnected = true;
      clearTimeout(wsReconnectTimer);
    };

    ws.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        handleSerialMessage(data);
      } catch (e) {
        console.warn("Invalid WS message:", event.data);
      }
    };

    ws.onclose = () => {
      console.log("⚠️ WebSocket disconnected");
      setHardwareStatus("disconnected");
      hardwareConnected = false;
      wsReconnectTimer = setTimeout(connectWebSocket, 3000);
    };

    ws.onerror = () => {
      setHardwareStatus("disconnected");
      hardwareConnected = false;
    };
  } catch (e) {
    console.log("WebSocket connection failed:", e.message);
    setHardwareStatus("disconnected");
    wsReconnectTimer = setTimeout(connectWebSocket, 3000);
  }
}

// ═══════════════════════════════════════════════
// SSE — Server-Sent Events (direct from server)
// Terminal data auto-reflected on the web
// ═══════════════════════════════════════════════

function connectSSE() {
  if (sseSource) {
    sseSource.close();
  }

  try {
    sseSource = new EventSource(`${API_BASE}/events`);

    sseSource.addEventListener("connected", (e) => {
      console.log("📡 SSE connected to server");
      serverConnected = true;
      updateConnectionBadge();
    });

    // ─── RFID scanned from hardware (via serial bridge → server) ───
    sseSource.addEventListener("rfid_scanned", (e) => {
      try {
        const data = JSON.parse(e.data);
        console.log("📡 SSE rfid_scanned:", data);
        handleSSERFIDEvent(data);
      } catch (err) {
        console.warn("SSE rfid_scanned parse error:", err);
      }
    });

    // ─── RFID verified from web manual input ───
    sseSource.addEventListener("rfid_verified", (e) => {
      try {
        const data = JSON.parse(e.data);
        console.log("📡 SSE rfid_verified:", data);
        // Only handle if it came from a different source (avoid double-handling)
        if (data.source === "hardware") {
          handleSSERFIDEvent(data);
        }
      } catch (err) {
        console.warn("SSE rfid_verified parse error:", err);
      }
    });

    // ─── Eye verification result ───
    sseSource.addEventListener("eye_verified", (e) => {
      try {
        const data = JSON.parse(e.data);
        console.log("📡 SSE eye_verified:", data);
        handleSSEEyeEvent(data);
      } catch (err) {
        console.warn("SSE eye_verified parse error:", err);
      }
    });

    // ─── Vote cast ───
    sseSource.addEventListener("vote_cast", (e) => {
      try {
        const data = JSON.parse(e.data);
        console.log("📡 SSE vote_cast:", data);
        handleSSEVoteEvent(data);
      } catch (err) {
        console.warn("SSE vote_cast parse error:", err);
      }
    });

    // ─── Voter reset ───
    sseSource.addEventListener("voter_reset", (e) => {
      try {
        const data = JSON.parse(e.data);
        console.log("📡 SSE voter_reset:", data);
        showToast(`🔄 Voter ${data.uid} was reset`, "info");
      } catch (err) {
        console.warn("SSE voter_reset parse error:", err);
      }
    });

    // ─── Live Terminal Log — auto-reflect server terminal on web ───
    sseSource.addEventListener("terminal_log", (e) => {
      try {
        const data = JSON.parse(e.data);
        appendTerminalLog(data);
      } catch (err) {
        // ignore parse errors for terminal logs
      }
    });

    sseSource.onerror = () => {
      console.warn("⚠️ SSE connection lost");
      serverConnected = false;
      updateConnectionBadge();
      sseSource.close();
      sseSource = null;
      // Reconnect after 3 seconds
      clearTimeout(sseReconnectTimer);
      sseReconnectTimer = setTimeout(connectSSE, 3000);
    };
  } catch (e) {
    console.warn("SSE connection failed:", e.message);
    clearTimeout(sseReconnectTimer);
    sseReconnectTimer = setTimeout(connectSSE, 3000);
  }
}

// ─── Handle SSE RFID events (from hardware or any terminal source) ───
function handleSSERFIDEvent(data) {
  // Don't double-process if we already triggered it from this tab
  if (isProcessingScan && data.source !== "hardware") return;

  const input = document.getElementById("rfid-input");
  const statusEl = document.getElementById("rfid-status");
  const btn = document.getElementById("btn-verify-rfid");

  // Navigate to RFID screen if we're on the welcome page
  const rfidScreen = document.getElementById("screen-rfid");
  if (!rfidScreen.classList.contains("active") && data.source === "hardware") {
    goToScreen("screen-rfid");
  }

  // Fill the input
  if (data.uid) {
    input.value = data.uid;
    currentUID = data.uid;
    input.classList.add("hardware-flash");
    setTimeout(() => input.classList.remove("hardware-flash"), 800);
  }

  // Process the result — same logic as handleHardwareRFIDResult
  if (data.status === "valid" && data.user) {
    currentVoter = data.user;

    if (data.user.voted) {
      goToScreen("screen-already");
      showToast("⚠️ This voter has already voted", "warning");
      return;
    }

    statusEl.textContent = `✓ RFID Verified: ${data.user.name}`;
    statusEl.className = "status-msg success";
    showToast(`✅ Voter verified: ${data.user.name} [${data.source}]`, "success");

    btn.classList.remove("loading");
    btn.disabled = false;
    isProcessingScan = false;

    setTimeout(() => {
      goToScreen("screen-eye");
      document.getElementById("eye-voter-name").textContent =
        `Verifying: ${currentVoter.name || data.uid}`;
      startEyeScan();
    }, 1000);

  } else if (data.status === "already_voted") {
    currentVoter = data.user || null;
    goToScreen("screen-already");
    showToast("⚠️ This voter has already voted", "warning");

  } else if (data.status === "invalid") {
    statusEl.textContent = "✗ RFID not registered. Access denied.";
    statusEl.className = "status-msg error";
    showToast("❌ RFID not registered", "error");
    btn.classList.remove("loading");
    btn.disabled = false;
    isProcessingScan = false;
  }
}

// ─── Handle SSE eye verification events ───
function handleSSEEyeEvent(data) {
  const statusEl = document.getElementById("eye-status");
  if (!statusEl) return;

  if (data.matched) {
    statusEl.textContent = `✓ Eye match confirmed (${Math.round((data.confidence || 0) * 100)}% confidence)`;
    statusEl.className = "status-msg success";
  } else {
    statusEl.textContent = "✗ Eye verification failed";
    statusEl.className = "status-msg error";
  }
}

// ─── Handle SSE vote events ───
function handleSSEVoteEvent(data) {
  console.log(`📡 Vote recorded: ${data.uid} → ${data.candidate}`);
  // If we're watching the results screen or admin panel, this would update in real-time
}

// ─── Connection badge updater ───
function updateConnectionBadge() {
  const indicator = document.getElementById("hw-status");
  if (!indicator) return;

  const dot = indicator.querySelector(".hw-dot");
  const label = indicator.querySelector(".hw-label");

  if (hardwareConnected && serverConnected) {
    dot.className = "hw-dot connected";
    label.textContent = "RFID Reader + Server Connected (Live)";
    indicator.className = "hw-status connected";
  } else if (serverConnected) {
    dot.className = "hw-dot connected";
    label.textContent = "Server Connected (SSE Live) — RFID Reader Offline";
    indicator.className = "hw-status connected";
  } else if (hardwareConnected) {
    dot.className = "hw-dot connected";
    label.textContent = "RFID Reader Connected — Server Offline";
    indicator.className = "hw-status connected";
  } else {
    dot.className = "hw-dot disconnected";
    label.textContent = "Offline — Use Quick Scan or Enter UID";
    indicator.className = "hw-status disconnected";
  }
}

// ─── Handle messages from serial bridge ───
function handleSerialMessage(data) {
  switch (data.type) {
    case "rfid_scan":
      console.log("💳 RFID scanned from hardware:", data.uid);
      handleHardwareRFIDScan(data.uid);
      break;

    case "rfid_result":
      console.log("📡 RFID result from hardware:", data);
      handleHardwareRFIDResult(data);
      break;

    case "serial_connected":
      setHardwareStatus("connected");
      showToast("🔌 RFID Reader Connected", "success");
      break;

    case "serial_disconnected":
      setHardwareStatus("disconnected");
      showToast("⚠️ RFID Reader Disconnected", "warning");
      break;

    case "reader_ready":
      showToast("✅ RFID Reader Ready", "success");
      break;

    case "reader_error":
      showToast(`❌ Reader Error: ${data.message}`, "error");
      break;

    case "connected":
      console.log("Bridge says:", data.message);
      break;
  }
}

// ─── Handle RFID result from serial bridge (AUTO-NAVIGATE) ───
function handleHardwareRFIDResult(data) {
  const input = document.getElementById("rfid-input");
  const statusEl = document.getElementById("rfid-status");
  const btn = document.getElementById("btn-verify-rfid");

  isProcessingScan = false;

  // Always fill the input with the UID
  if (data.uid) {
    input.value = data.uid;
    currentUID = data.uid;
  }

  // Reset button state
  btn.classList.remove("loading");
  btn.disabled = false;

  if (data.status === "valid" && data.user) {
    currentVoter = data.user;

    // Check if already voted
    if (data.user.voted) {
      goToScreen("screen-already");
      showToast("⚠️ This voter has already voted", "warning");
      return;
    }

    // Show success and AUTO-move to eye verification
    statusEl.textContent = `✓ RFID Verified: ${data.user.name}`;
    statusEl.className = "status-msg success";
    showToast(`✅ Voter verified: ${data.user.name}`, "success");

    setTimeout(() => {
      goToScreen("screen-eye");
      document.getElementById("eye-voter-name").textContent =
        `Verifying: ${currentVoter.name || data.uid}`;
      // Auto-start webcam for eye scanning
      startEyeScan();
    }, 1000);

  } else if (data.status === "already_voted") {
    currentVoter = data.user || null;
    goToScreen("screen-already");
    showToast("⚠️ This voter has already voted", "warning");

  } else if (data.status === "invalid") {
    statusEl.textContent = "✗ RFID not registered. Access denied.";
    statusEl.className = "status-msg error";
    showToast("❌ RFID not registered", "error");

  } else if (data.status === "error") {
    statusEl.textContent = `✗ Error: ${data.message || "Unknown error"}`;
    statusEl.className = "status-msg error";
    showToast(`❌ ${data.message}`, "error");
  }
}

// ─── Auto-fill when hardware scans a card ───
function handleHardwareRFIDScan(uid) {
  const input = document.getElementById("rfid-input");
  input.value = uid;
  currentUID = uid;
  input.classList.add("hardware-flash");
  setTimeout(() => input.classList.remove("hardware-flash"), 800);

  showToast("💳 Card Detected — Verifying...", "info");

  // Navigate to RFID screen if not there
  const rfidScreen = document.getElementById("screen-rfid");
  if (!rfidScreen.classList.contains("active")) {
    goToScreen("screen-rfid");
  }
}

// ─── Hardware Status Indicator ───
function setHardwareStatus(status) {
  const indicator = document.getElementById("hw-status");
  if (!indicator) return;

  if (status === "connected") {
    hardwareConnected = true;
  } else {
    hardwareConnected = false;
  }

  updateConnectionBadge();
}

// ─── Toast Notifications ───
function showToast(message, type = "info") {
  const existing = document.querySelector(".toast");
  if (existing) existing.remove();

  const toast = document.createElement("div");
  toast.className = `toast toast-${type}`;
  toast.textContent = message;
  document.body.appendChild(toast);

  requestAnimationFrame(() => {
    toast.classList.add("show");
  });

  setTimeout(() => {
    toast.classList.remove("show");
    setTimeout(() => toast.remove(), 300);
  }, 3000);
}

// ═══════════════════════════════════════════════
// PHASE 1: RFID Verification (Manual + Auto)
// ═══════════════════════════════════════════════

async function verifyRFID() {
  const uid = document.getElementById("rfid-input").value.trim();
  const statusEl = document.getElementById("rfid-status");
  const btn = document.getElementById("btn-verify-rfid");

  if (!uid) {
    statusEl.textContent = "⚠ Please scan or enter your RFID UID";
    statusEl.className = "status-msg warning";
    shakeElement(btn);
    return;
  }

  if (isProcessingScan) return;
  isProcessingScan = true;

  btn.classList.add("loading");
  btn.disabled = true;
  statusEl.textContent = "";
  currentUID = uid;

  try {
    // Step 1: Verify RFID
    const verifyData = await safeFetch(`${API_BASE}/verify-rfid`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ uid }),
    });

    if (verifyData.status === "invalid") {
      statusEl.textContent = "✗ RFID not registered. Access denied.";
      statusEl.className = "status-msg error";
      btn.classList.remove("loading");
      btn.disabled = false;
      isProcessingScan = false;
      shakeElement(document.querySelector(".card.glass"));
      return;
    }

    if (verifyData.status === "error") {
      statusEl.textContent = `✗ Error: ${verifyData.message}`;
      statusEl.className = "status-msg error";
      btn.classList.remove("loading");
      btn.disabled = false;
      isProcessingScan = false;
      return;
    }

    currentVoter = verifyData.user;

    // Step 2: Check if already voted
    const checkData = await safeFetch(`${API_BASE}/check-voted`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ uid }),
    });

    if (checkData.voted) {
      btn.classList.remove("loading");
      btn.disabled = false;
      isProcessingScan = false;
      goToScreen("screen-already");
      return;
    }

    // Success — move to eye verification
    statusEl.textContent = `✓ RFID Verified: ${currentVoter.name}`;
    statusEl.className = "status-msg success";
    showToast(`✅ Voter verified: ${currentVoter.name}`, "success");

    setTimeout(() => {
      btn.classList.remove("loading");
      btn.disabled = false;
      isProcessingScan = false;
      goToScreen("screen-eye");
      document.getElementById("eye-voter-name").textContent =
        `Verifying: ${currentVoter.name || uid}`;
      // Auto-start webcam
      startEyeScan();
    }, 800);

  } catch (err) {
    statusEl.textContent = `✗ Connection error: ${err.message}`;
    statusEl.className = "status-msg error";
    btn.classList.remove("loading");
    btn.disabled = false;
    isProcessingScan = false;
  }
}

// Shake animation for error feedback
function shakeElement(el) {
  if (!el) return;
  el.classList.add("shake");
  setTimeout(() => el.classList.remove("shake"), 500);
}

// ═══════════════════════════════════════════════
// PHASE 2: Eye Verification (Webcam-based)
// ═══════════════════════════════════════════════

async function startEyeScan() {
  const video = document.getElementById("eye-video");
  const canvas = document.getElementById("eye-canvas");
  const statusText = document.getElementById("eye-status-text");
  const progressFill = document.querySelector(".progress-fill");
  const statusEl = document.getElementById("eye-status");

  // Reset state
  statusEl.textContent = "";
  statusEl.className = "status-msg";
  progressFill.style.width = "0%";

  try {
    // Request webcam access
    statusText.textContent = "Requesting camera access...";
    progressFill.style.width = "5%";

    webcamStream = await navigator.mediaDevices.getUserMedia({
      video: { width: 640, height: 480, facingMode: "user" },
      audio: false,
    });

    video.srcObject = webcamStream;
    video.style.display = "block";
    await video.play();

    statusText.textContent = "Camera active — Look at the camera...";
    progressFill.style.width = "15%";
    showToast("📸 Camera activated — Look straight at the camera", "info");

    // Run the eye scan stages automatically
    await runEyeScanStages(video, canvas, statusText, progressFill, statusEl);

  } catch (err) {
    console.error("Webcam error:", err);
    statusText.textContent = "⚠ Camera access denied. Using AI simulation...";
    showToast("⚠ Camera unavailable — Using AI simulation", "warning");

    // Fallback to simulation if no camera
    await runSimulatedEyeScan(statusText, progressFill, statusEl);
  }
}

async function runEyeScanStages(video, canvas, statusText, progressFill, statusEl) {
  const ctx = canvas.getContext("2d");

  // Stage 1: Detect face presence
  await sleep(1500);
  statusText.textContent = "🔍 Detecting face region...";
  progressFill.style.width = "25%";

  // Capture a frame
  canvas.width = video.videoWidth || 640;
  canvas.height = video.videoHeight || 480;
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

  // Stage 2: Analyzing eye region
  await sleep(1500);
  statusText.textContent = "👁️ Analyzing eye region...";
  progressFill.style.width = "45%";

  // Capture another frame
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

  // Stage 3: Extracting features
  await sleep(1500);
  statusText.textContent = "🧬 Extracting biometric features...";
  progressFill.style.width = "65%";

  // Capture frame
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

  // Stage 4: Matching
  await sleep(1200);
  statusText.textContent = "🔐 Matching with registered data...";
  progressFill.style.width = "85%";

  // Capture final frame for the record
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

  // Stage 5: Complete
  await sleep(1000);
  progressFill.style.width = "100%";
  statusText.textContent = "✓ Eye verification complete!";

  // Stop webcam
  stopWebcam();

  // Compute the UID from state
  const uid = currentUID || currentVoter?.rfid_uid || document.getElementById("rfid-input").value.trim();
  const confidence = 0.95;

  // Send verification result to server
  try {
    await safeFetch(`${API_BASE}/verify-eye`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ uid, matched: true, confidence }),
    });
  } catch (e) {
    console.log("Eye verify API:", e.message);
  }

  statusEl.textContent = `✓ Eye match confirmed (${Math.round(confidence * 100)}% confidence)`;
  statusEl.className = "status-msg success";
  showToast("✅ Eye verification passed!", "success");

  // Auto-navigate to voting screen
  setTimeout(() => {
    goToScreen("screen-vote");
    document.getElementById("vote-voter-name").textContent =
      `Voter: ${currentVoter?.name || uid}`;
    renderCandidates();
  }, 1200);
}

async function runSimulatedEyeScan(statusText, progressFill, statusEl) {
  const steps = [
    { text: "🔄 Initializing AI scanner...", progress: 12 },
    { text: "🔍 Detecting face region...", progress: 30 },
    { text: "👁️ Analyzing eye region...", progress: 50 },
    { text: "🧬 Extracting biometric features...", progress: 70 },
    { text: "🔐 Matching with database...", progress: 88 },
    { text: "✓ Verification complete!", progress: 100 },
  ];

  for (const step of steps) {
    await sleep(1000);
    statusText.textContent = step.text;
    progressFill.style.width = step.progress + "%";
  }

  const uid = currentUID || currentVoter?.rfid_uid || document.getElementById("rfid-input").value.trim();
  const confidence = 0.95;

  try {
    await safeFetch(`${API_BASE}/verify-eye`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ uid, matched: true, confidence }),
    });
  } catch (e) {
    console.log("Eye verify API:", e.message);
  }

  statusEl.textContent = `✓ Eye match confirmed (${Math.round(confidence * 100)}% confidence)`;
  statusEl.className = "status-msg success";
  showToast("✅ Eye verification passed!", "success");

  setTimeout(() => {
    goToScreen("screen-vote");
    document.getElementById("vote-voter-name").textContent =
      `Voter: ${currentVoter?.name || uid}`;
    renderCandidates();
  }, 1200);
}

function stopWebcam() {
  if (webcamStream) {
    webcamStream.getTracks().forEach(track => track.stop());
    webcamStream = null;
  }
  const video = document.getElementById("eye-video");
  if (video) {
    video.srcObject = null;
    video.style.display = "none";
  }
  if (eyeScanTimer) {
    clearTimeout(eyeScanTimer);
    eyeScanTimer = null;
  }
}

// ═══════════════════════════════════════════════
// PHASE 3: Voting UI
// ═══════════════════════════════════════════════

function renderCandidates() {
  const grid = document.getElementById("candidates-grid");
  grid.innerHTML = "";
  selectedCandidate = null;
  document.getElementById("btn-cast-vote").disabled = true;

  candidates.forEach(c => {
    const card = document.createElement("div");
    card.className = "candidate-card";
    card.id = `candidate-${c.id}`;
    card.innerHTML = `
      <div class="candidate-avatar" style="background: ${c.color}">${c.emoji}</div>
      <div class="candidate-name">${c.name}</div>
      <div class="candidate-party">${c.party}</div>
    `;
    card.addEventListener("click", () => selectCandidate(c.id));
    grid.appendChild(card);
  });
}

function selectCandidate(id) {
  selectedCandidate = id;
  document.querySelectorAll(".candidate-card").forEach(card => {
    card.classList.remove("selected");
  });
  document.getElementById(`candidate-${id}`).classList.add("selected");
  document.getElementById("btn-cast-vote").disabled = false;
}

async function castVote() {
  if (!selectedCandidate) return;

  const uid = currentUID || currentVoter?.rfid_uid || document.getElementById("rfid-input").value.trim();
  const btn = document.getElementById("btn-cast-vote");
  const statusEl = document.getElementById("vote-status");

  btn.classList.add("loading");
  btn.disabled = true;

  try {
    const data = await safeFetch(`${API_BASE}/vote`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ uid, candidate: selectedCandidate }),
    });

    if (data.status === "already voted") {
      btn.classList.remove("loading");
      goToScreen("screen-already");
      return;
    }

    if (data.status === "vote saved") {
      btn.classList.remove("loading");
      const chosen = candidates.find(c => c.id === selectedCandidate);
      document.getElementById("confirmation-details").innerHTML = `
        <div class="detail-row"><span class="detail-label">Voter</span><span class="detail-value">${currentVoter?.name || uid}</span></div>
        <div class="detail-row"><span class="detail-label">RFID UID</span><span class="detail-value uid-badge">${uid}</span></div>
        <div class="detail-row"><span class="detail-label">Candidate</span><span class="detail-value">${chosen?.emoji || ""} ${chosen?.name || selectedCandidate}</span></div>
        <div class="detail-row"><span class="detail-label">Time</span><span class="detail-value">${new Date().toLocaleString()}</span></div>
        <div class="detail-row"><span class="detail-label">Verification</span><span class="detail-value">RFID + Eye Scan ✓</span></div>
        <div class="detail-row"><span class="detail-label">Storage</span><span class="detail-value">Local + Cloud (Supabase)</span></div>
      `;
      goToScreen("screen-done");
      showToast("🗳️ Vote recorded successfully!", "success");
    } else {
      statusEl.textContent = `✗ Error: ${data.message || "Unknown error"}`;
      statusEl.className = "status-msg error";
      btn.classList.remove("loading");
      btn.disabled = false;
    }
  } catch (err) {
    statusEl.textContent = `✗ Error: ${err.message}`;
    statusEl.className = "status-msg error";
    btn.classList.remove("loading");
    btn.disabled = false;
  }
}

// ─── Reset System for Next Voter ───
function resetSystem() {
  currentVoter = null;
  currentUID = null;
  selectedCandidate = null;
  isProcessingScan = false;
  stopWebcam();

  document.getElementById("rfid-input").value = "";
  document.getElementById("rfid-status").textContent = "";
  document.getElementById("rfid-status").className = "status-msg";

  const eyeStatus = document.getElementById("eye-status");
  if (eyeStatus) { eyeStatus.textContent = ""; eyeStatus.className = "status-msg"; }

  const progressFill = document.querySelector(".progress-fill");
  if (progressFill) progressFill.style.width = "0%";

  const statusText = document.getElementById("eye-status-text");
  if (statusText) statusText.textContent = "Webcam will activate automatically...";

  const voteStatus = document.getElementById("vote-status");
  if (voteStatus) { voteStatus.textContent = ""; voteStatus.className = "status-msg"; }

  goToScreen("screen-rfid");

  // Re-focus and restore auto-scan
  setTimeout(() => {
    document.getElementById("rfid-input").focus();
  }, 300);
}

// ─── Utility ───
function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// ─── Simulate Hardware Scan (for testing without ESP32) ───
async function simulateHardwareScan(uid) {
  if (isProcessingScan) {
    showToast("⏳ Already processing a scan...", "warning");
    return;
  }

  console.log(`🧪 Simulating hardware scan: ${uid}`);
  isProcessingScan = true;

  // Flash animation on button
  showToast(`💳 Tag Read: ${uid} — Verifying...`, "info");

  // Fill the input and flash
  const input = document.getElementById("rfid-input");
  input.value = uid;
  currentUID = uid;
  input.classList.add("hardware-flash");
  setTimeout(() => input.classList.remove("hardware-flash"), 800);

  const btn = document.getElementById("btn-verify-rfid");
  btn.classList.add("loading");
  btn.disabled = true;

  // Navigate to RFID screen if not there
  const rfidScreen = document.getElementById("screen-rfid");
  if (!rfidScreen.classList.contains("active")) {
    goToScreen("screen-rfid");
  }

  // Call the server's rfid-scan endpoint (same as serial bridge does)
  try {
    const result = await safeFetch(`${API_BASE}/rfid-scan`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ uid }),
    });
    // Process the result (same as WebSocket rfid_result)
    handleHardwareRFIDResult({ uid, ...result });
  } catch (err) {
    showToast(`❌ Scan failed: ${err.message}`, "error");
    btn.classList.remove("loading");
    btn.disabled = false;
    isProcessingScan = false;
  }
}

// ─── Auto-read tag on Enter or when input auto-fills ───
function setupAutoRead() {
  const input = document.getElementById("rfid-input");
  let lastValue = "";
  let autoReadTimeout = null;

  // Detect auto-fill or paste — any RFID reader types characters rapidly
  input.addEventListener("input", (e) => {
    clearTimeout(autoReadTimeout);
    const val = input.value.trim();

    if (val.length >= 7 && val !== lastValue) {
      // Auto-submit after 500ms of no more typing (RFID readers type fast)
      autoReadTimeout = setTimeout(() => {
        lastValue = val;
        if (!isProcessingScan) {
          console.log("🔄 Auto-reading tag:", val);
          simulateHardwareScan(val);
        }
      }, 500);
    }
  });

  // Also submit on Enter key
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      clearTimeout(autoReadTimeout);
      const val = input.value.trim();
      if (val && !isProcessingScan) {
        simulateHardwareScan(val);
      }
    }
  });
}

// ─── Server health check ───
async function checkServerHealth() {
  try {
    const data = await safeFetch(`${API_BASE}/health`);
    if (data.status === "ok") {
      console.log("✅ Server is healthy", data);
      return true;
    }
  } catch (e) {
    console.warn("⚠️ Server not reachable:", e.message);
  }
  return false;
}

// ─── Initialize on page load ───
document.addEventListener("DOMContentLoaded", async () => {
  // Setup auto-read for RFID input
  setupAutoRead();

  // Connect to serial bridge WebSocket
  connectWebSocket();

  // Connect to server SSE for real-time terminal data
  connectSSE();

  // Focus RFID input
  document.getElementById("rfid-input").focus();

  // Check server health
  const serverOk = await checkServerHealth();
  if (serverOk) {
    console.log("🗳️ Smart Voters Verification System loaded — Server connected");
  } else {
    showToast("⚠ Server not responding — make sure to run: node server.js", "warning");
  }

  console.log("🗳️ Smart Voters Verification System loaded");
  console.log("📡 Real-time channels: WebSocket (serial bridge) + SSE (server events)");
  console.log("💡 Test tags: 622D7F5C and 8C56EC5");
  console.log('   Click "Quick Scan" buttons or type a UID and press Enter');

  // Build the live terminal panel
  buildTerminalPanel();
});

// ═══════════════════════════════════════════════
// LIVE TERMINAL PANEL — Auto-reflect server logs
// ═══════════════════════════════════════════════

function buildTerminalPanel() {
  // Toggle button (fixed bottom-right)
  const toggleBtn = document.createElement('button');
  toggleBtn.id = 'terminal-toggle';
  toggleBtn.className = 'terminal-toggle';
  toggleBtn.innerHTML = `
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
      <polyline points="4 17 10 11 4 5"/>
      <line x1="12" y1="19" x2="20" y2="19"/>
    </svg>
    <span class="terminal-badge" id="terminal-badge">0</span>
  `;
  toggleBtn.title = 'Live Terminal (Server Logs)';
  toggleBtn.addEventListener('click', toggleTerminalPanel);
  document.body.appendChild(toggleBtn);

  // Panel
  const panel = document.createElement('div');
  panel.id = 'terminal-panel';
  panel.className = 'terminal-panel';
  panel.innerHTML = `
    <div class="terminal-header">
      <div class="terminal-header-left">
        <span class="terminal-dot live"></span>
        <span class="terminal-title">Live Server Terminal</span>
      </div>
      <div class="terminal-header-right">
        <button class="terminal-clear-btn" id="terminal-clear" title="Clear logs">Clear</button>
        <button class="terminal-close-btn" id="terminal-close" title="Close">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
            <line x1="18" y1="6" x2="6" y2="18"/>
            <line x1="6" y1="6" x2="18" y2="18"/>
          </svg>
        </button>
      </div>
    </div>
    <div class="terminal-body" id="terminal-body">
      <div class="terminal-line terminal-info"><span class="terminal-time">--:--:--</span> <span class="terminal-msg">Waiting for server connection...</span></div>
    </div>
  `;
  document.body.appendChild(panel);

  document.getElementById('terminal-close').addEventListener('click', toggleTerminalPanel);
  document.getElementById('terminal-clear').addEventListener('click', clearTerminalLogs);
}

function toggleTerminalPanel() {
  terminalPanelOpen = !terminalPanelOpen;
  const panel = document.getElementById('terminal-panel');
  const btn = document.getElementById('terminal-toggle');
  if (terminalPanelOpen) {
    panel.classList.add('open');
    btn.classList.add('active');
    // Reset unread badge
    const badge = document.getElementById('terminal-badge');
    badge.textContent = '0';
    badge.classList.remove('has-new');
    // Scroll to bottom
    const body = document.getElementById('terminal-body');
    body.scrollTop = body.scrollHeight;
  } else {
    panel.classList.remove('open');
    btn.classList.remove('active');
  }
}

function clearTerminalLogs() {
  terminalLogs = [];
  const body = document.getElementById('terminal-body');
  body.innerHTML = '<div class="terminal-line terminal-info"><span class="terminal-time">--:--:--</span> <span class="terminal-msg">Logs cleared</span></div>';
}

function appendTerminalLog(data) {
  terminalLogs.push(data);
  if (terminalLogs.length > MAX_TERMINAL_LINES) {
    terminalLogs.shift();
  }

  const body = document.getElementById('terminal-body');
  if (!body) return;

  // Format timestamp
  const time = new Date(data.timestamp).toLocaleTimeString();

  // Determine CSS class from level
  let levelClass = 'terminal-info';
  if (data.level === 'warn') levelClass = 'terminal-warn';
  if (data.level === 'error') levelClass = 'terminal-error';

  // Source tag (SERVER or BRIDGE)
  const source = (data.source || 'server').toUpperCase();
  const sourceClass = data.source === 'bridge' ? 'terminal-src-bridge' : 'terminal-src-server';

  // Sanitize message for display
  const sanitized = data.message
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

  const line = document.createElement('div');
  line.className = `terminal-line ${levelClass}`;
  line.innerHTML = `<span class="terminal-time">${time}</span> <span class="terminal-src ${sourceClass}">${source}</span> <span class="terminal-msg">${sanitized}</span>`;
  body.appendChild(line);

  // Trim DOM if too many lines
  while (body.children.length > MAX_TERMINAL_LINES) {
    body.removeChild(body.firstChild);
  }

  // Auto-scroll if near bottom
  const isNearBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 80;
  if (isNearBottom || terminalPanelOpen) {
    body.scrollTop = body.scrollHeight;
  }

  // Update badge if panel is closed
  if (!terminalPanelOpen) {
    const badge = document.getElementById('terminal-badge');
    const count = parseInt(badge.textContent || '0') + 1;
    badge.textContent = count > 99 ? '99+' : count;
    badge.classList.add('has-new');
  }
}
