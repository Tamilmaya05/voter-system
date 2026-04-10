require("dotenv").config();
const express = require("express");
const cors = require("cors");
const fs = require("fs");
const path = require("path");
const { createClient } = require("@supabase/supabase-js");

const app = express();
app.use(express.json({ limit: "10mb" }));
app.use(cors());

// Serve static frontend files
app.use(express.static(path.join(__dirname, "public")));

// ─── Supabase Connection (with validation) ───
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_KEY;

if (!SUPABASE_URL || !SUPABASE_KEY) {
  console.error("❌ Missing SUPABASE_URL or SUPABASE_KEY in .env file!");
  console.error("   Create a .env file with:");
  console.error("   SUPABASE_URL=https://your-project.supabase.co");
  console.error("   SUPABASE_KEY=your-anon-key");
  process.exit(1);
}

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);

const VOTES_FILE = path.join(__dirname, "votes.json");

// Ensure votes.json exists on startup
if (!fs.existsSync(VOTES_FILE)) {
  fs.writeFileSync(VOTES_FILE, JSON.stringify([], null, 2));
}

// In-memory auth session tracking
const authSessions = {};

// ─── Server-Sent Events (SSE) — Push terminal events to web clients ───
let sseClients = [];

function broadcastSSE(event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  sseClients.forEach((res) => {
    try {
      res.write(payload);
    } catch (e) {
      // client disconnected
    }
  });
}

// ─── Terminal Log Capture — Stream all console output to web via SSE ───
const originalConsoleLog = console.log.bind(console);
const originalConsoleWarn = console.warn.bind(console);
const originalConsoleError = console.error.bind(console);
let terminalLogId = 0;

function captureAndBroadcast(level, args, source = 'server') {
  const message = args.map(a => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' ');
  terminalLogId++;
  broadcastSSE('terminal_log', {
    id: terminalLogId,
    level,
    source,
    message,
    timestamp: Date.now(),
  });
}

console.log = (...args) => {
  originalConsoleLog(...args);
  captureAndBroadcast('info', args);
};

console.warn = (...args) => {
  originalConsoleWarn(...args);
  captureAndBroadcast('warn', args);
};

console.error = (...args) => {
  originalConsoleError(...args);
  captureAndBroadcast('error', args);
};

// ─── UID Normalization ───
// Database may store "8C 56 EC 5" or "8C56EC5" (no zero-padding)
// Arduino sends "8C56EC05" (zero-padded per byte)
// We must try ALL possible formats to find a match

function uidWithSpaces(uid) {
  const clean = uid.replace(/\s+/g, "").toUpperCase();
  return clean.match(/.{1,2}/g)?.join(" ") || clean;
}

function uidWithoutSpaces(uid) {
  return uid.replace(/\s+/g, "").toUpperCase();
}

// Strip leading zeros from each hex byte pair: "8C56EC05" → "8C56EC5"
function uidStripZeros(uid) {
  const clean = uid.replace(/\s+/g, "").toUpperCase();
  const bytes = clean.match(/.{1,2}/g) || [clean];
  return bytes.map(b => b.replace(/^0+/, '') || '0').join('');
}

// Zero-pad each hex byte to 2 chars: "8C56EC5" → "8C56EC05"
function uidZeroPad(uid) {
  const clean = uid.replace(/\s+/g, "").toUpperCase();
  // Split into bytes — try 2-char pairs, but if odd length, last byte is 1 char
  const bytes = clean.match(/.{1,2}/g) || [clean];
  return bytes.map(b => b.padStart(2, '0')).join('');
}

// Spaced version with stripped zeros: "8C 56 EC 5"
function uidSpacedStripped(uid) {
  const clean = uid.replace(/\s+/g, "").toUpperCase();
  const bytes = clean.match(/.{1,2}/g) || [clean];
  return bytes.map(b => b.replace(/^0+/, '') || '0').join(' ');
}

async function findVoterByUID(uid, selectFields = "*") {
  // Generate all possible UID formats
  const variants = [
    uidWithoutSpaces(uid),       // "8C56EC05"
    uidStripZeros(uid),          // "8C56EC5"  
    uidZeroPad(uid),             // "8C56EC05"
    uidWithSpaces(uid),          // "8C 56 EC 05"
    uidSpacedStripped(uid),      // "8C 56 EC 5"
    uid.trim().toUpperCase(),    // original as-is
  ];
  
  // Deduplicate
  const uniqueVariants = [...new Set(variants)];
  
  console.log(`🔎 Looking up UID: "${uid}" → trying ${uniqueVariants.length} formats: ${uniqueVariants.join(', ')}`);

  for (const variant of uniqueVariants) {
    const { data, error } = await supabase
      .from("voters")
      .select(selectFields)
      .eq("rfid_uid", variant);

    if (!error && data && data.length > 0) {
      console.log(`  ✅ Matched with format: "${variant}"`);
      return { data, error: null };
    }
  }

  // Nothing found
  console.log(`  ⚠️ No match found for any UID format`);
  return { data: [], error: null };
}

// ─── Test Supabase connection on startup ───
async function testSupabaseConnection() {
  try {
    const { data, error } = await supabase.from("voters").select("id").limit(1);
    if (error) {
      console.error(`⚠️  Supabase connection issue: ${error.message}`);
      console.error(`   Make sure the 'voters' table exists in your Supabase database.`);
      return false;
    }
    console.log(`✅ Supabase connected! (voters table accessible)`);
    return true;
  } catch (err) {
    console.error(`❌ Supabase connection failed: ${err.message}`);
    return false;
  }
}

// ─── Terminal Log Ingestion — External processes push logs here ───
app.post("/terminal-log", (req, res) => {
  const { level, message, source } = req.body;
  if (!message) return res.status(400).json({ status: "error", message: "message is required" });
  terminalLogId++;
  broadcastSSE('terminal_log', {
    id: terminalLogId,
    level: level || 'info',
    source: source || 'bridge',
    message,
    timestamp: Date.now(),
  });
  return res.json({ status: "ok" });
});

// ─── SSE Endpoint — Frontend connects here for real-time updates ───
app.get("/events", (req, res) => {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
    "Access-Control-Allow-Origin": "*",
  });

  // Send initial connection event
  res.write(`event: connected\ndata: ${JSON.stringify({ message: "SSE connected", timestamp: Date.now() })}\n\n`);

  sseClients.push(res);
  console.log(`📡 SSE client connected (${sseClients.length} total)`);

  req.on("close", () => {
    sseClients = sseClients.filter((c) => c !== res);
    console.log(`📡 SSE client disconnected (${sseClients.length} remaining)`);
  });
});

// ─── Audit Logger (saves to Supabase audit_logs table) ───
async function logAudit(eventType, rfidUid, voterName, details) {
  try {
    await supabase.from("audit_logs").insert({
      event_type: eventType,
      rfid_uid: rfidUid || null,
      voter_name: voterName || null,
      details: details || null,
    });
  } catch (err) {
    console.log(`⚠️  Audit log failed: ${err.message}`);
  }
}

// ─────────────────────────────────────────────
// PHASE 1 APIs
// ─────────────────────────────────────────────

// 1. RFID Verify (manual input from web)
app.post("/verify-rfid", async (req, res) => {
  try {
    const { uid } = req.body;

    if (!uid) {
      return res.status(400).json({ status: "error", message: "UID is required" });
    }

    console.log(`🔍 Verifying RFID: ${uid}`);

    const { data, error } = await findVoterByUID(uid);

    if (error) {
      console.error(`❌ Supabase query error: ${error.message}`);
      return res.status(500).json({ status: "error", message: `Database error: ${error.message}` });
    }

    if (data && data.length > 0) {
      const voter = data[0];

      // Check if already voted — skip eye recognition entirely
      if (voter.voted) {
        console.log(`⚠️  Voter ${voter.name} has already voted`);

        broadcastSSE("rfid_verified", {
          type: "rfid_result",
          uid,
          status: "already_voted",
          user: voter,
          source: "web_manual",
          timestamp: Date.now(),
        });

        return res.json({
          status: "already_voted",
          message: `${voter.name} has already voted`,
          user: voter,
        });
      }

      // Initialize auth session
      authSessions[uid] = {
        rfid: true,
        eye: false,
        voter: voter,
        timestamp: Date.now(),
      };

      console.log(`✅ Voter found: ${voter.name}`);

      // Push to all web clients via SSE
      broadcastSSE("rfid_verified", {
        type: "rfid_result",
        uid,
        status: "valid",
        user: voter,
        source: "web_manual",
        timestamp: Date.now(),
      });

      return res.json({ status: "valid", user: voter });
    } else {
      console.log(`❌ RFID ${uid} not found in database`);

      broadcastSSE("rfid_verified", {
        type: "rfid_result",
        uid,
        status: "invalid",
        source: "web_manual",
        timestamp: Date.now(),
      });
      return res.json({ status: "invalid" });
    }
  } catch (err) {
    console.error(`❌ verify-rfid error: ${err.message}`);
    return res.status(500).json({ status: "error", message: err.message });
  }
});

// 2. RFID Scan (from serial bridge / hardware)
app.post("/rfid-scan", async (req, res) => {
  try {
    const { uid } = req.body;

    if (!uid) {
      return res.status(400).json({ status: "error", message: "UID is required" });
    }

    console.log(`💳 Hardware RFID scan received: ${uid}`);

    // Look up voter in Supabase (try both spaced and unspaced UID formats)
    const { data, error } = await findVoterByUID(uid);

    if (error) {
      console.error(`❌ Supabase query error: ${error.message}`);
      return res.json({ status: "error", message: `Database error: ${error.message}` });
    }

    if (data && data.length > 0) {
      const voter = data[0];

      // Check if already voted
      if (voter.voted) {
        console.log(`⚠️  Voter ${voter.name} has already voted`);

        broadcastSSE("rfid_scanned", {
          type: "rfid_result",
          uid,
          status: "already_voted",
          user: voter,
          source: "hardware",
          timestamp: Date.now(),
        });

        return res.json({
          status: "already_voted",
          message: `${voter.name} has already voted`,
          user: voter,
        });
      }

      // Initialize auth session
      authSessions[uid] = {
        rfid: true,
        eye: false,
        voter: voter,
        timestamp: Date.now(),
      };

      console.log(`✅ Voter verified: ${voter.name}`);

      // Push to all web clients via SSE
      broadcastSSE("rfid_scanned", {
        type: "rfid_result",
        uid,
        status: "valid",
        user: voter,
        message: `Voter verified: ${voter.name}`,
        source: "hardware",
        timestamp: Date.now(),
      });

      // Audit log
      logAudit("rfid_verified", uid, voter.name, "RFID card scanned from hardware");
      return res.json({
        status: "valid",
        message: `Voter verified: ${voter.name}`,
        user: voter,
      });
    } else {
      console.log(`❌ RFID ${uid} not registered`);

      broadcastSSE("rfid_scanned", {
        type: "rfid_result",
        uid,
        status: "invalid",
        message: "RFID not registered",
        source: "hardware",
        timestamp: Date.now(),
      });

      return res.json({ status: "invalid", message: "RFID not registered" });
    }
  } catch (err) {
    console.error(`❌ rfid-scan error: ${err.message}`);
    return res.status(500).json({ status: "error", message: err.message });
  }
});

// 3. Check if voter already voted
app.post("/check-voted", async (req, res) => {
  try {
    const { uid } = req.body;

    if (!uid) {
      return res.status(400).json({ status: "error", message: "UID is required" });
    }

    const { data, error } = await findVoterByUID(uid, "voted");

    if (error) {
      console.error(`❌ Supabase query error: ${error.message}`);
      return res.status(500).json({ status: "error", message: `Database error: ${error.message}` });
    }

    if (data && data.length > 0) {
      return res.json({ status: "success", voted: data[0].voted || false });
    } else {
      return res.json({ status: "error", message: "Voter not found" });
    }
  } catch (err) {
    console.error(`❌ check-voted error: ${err.message}`);
    return res.status(500).json({ status: "error", message: err.message });
  }
});

// 4. Eye verification result (called by Python script)
app.post("/verify-eye", (req, res) => {
  try {
    const { uid, matched, confidence } = req.body;

    if (!uid) {
      return res.status(400).json({ status: "error", message: "UID is required" });
    }

    if (authSessions[uid]) {
      authSessions[uid].eye = matched === true;
      authSessions[uid].eyeConfidence = confidence || 0;
      authSessions[uid].eyeTimestamp = Date.now();

      // Push eye result to web clients via SSE
      broadcastSSE("eye_verified", {
        type: "eye_result",
        uid,
        matched: authSessions[uid].eye,
        confidence: authSessions[uid].eyeConfidence,
        authComplete: authSessions[uid].rfid && authSessions[uid].eye,
        timestamp: Date.now(),
      });

      return res.json({
        status: "success",
        message: matched ? "Eye verified" : "Eye not matched",
        authComplete: authSessions[uid].rfid && authSessions[uid].eye,
      });
    } else {
      return res.json({ status: "error", message: "No RFID session found. Scan RFID first." });
    }
  } catch (err) {
    return res.status(500).json({ status: "error", message: err.message });
  }
});

// 5. Check full authentication status
app.post("/auth-status", (req, res) => {
  try {
    const { uid } = req.body;

    if (!uid) {
      return res.status(400).json({ status: "error", message: "UID is required" });
    }

    const session = authSessions[uid];

    if (!session) {
      return res.json({
        status: "no_session",
        rfid: false,
        eye: false,
        canVote: false,
      });
    }

    // ML Decision Logic (Phase 3)
    const eyeConfidence = session.eyeConfidence || 0;
    const canVote = session.rfid && session.eye && eyeConfidence > 0.9;

    return res.json({
      status: "success",
      rfid: session.rfid,
      eye: session.eye,
      eyeConfidence: eyeConfidence,
      canVote: canVote,
      voter: session.voter,
    });
  } catch (err) {
    return res.status(500).json({ status: "error", message: err.message });
  }
});

// 6. Vote save (saves locally + Supabase)
app.post("/vote", async (req, res) => {
  try {
    const { uid, candidate } = req.body;

    if (!uid || !candidate) {
      return res.json({ status: "error", message: "UID and candidate are required" });
    }

    // Normalize UID for consistent local storage
    const normalizedUid = uidWithoutSpaces(uid);

    let votes = [];
    try {
      const fileContent = fs.readFileSync(VOTES_FILE, "utf-8");
      votes = JSON.parse(fileContent);
    } catch (e) {
      votes = [];
    }

    // Check duplicate using normalized UID
    const already = votes.find(v => uidWithoutSpaces(v.uid) === normalizedUid);

    if (already) {
      return res.json({ status: "already voted" });
    }

    votes.push({ uid: normalizedUid, candidate, timestamp: new Date().toISOString() });

    fs.writeFileSync(VOTES_FILE, JSON.stringify(votes, null, 2));
    console.log(`🗳️  Vote saved locally: ${normalizedUid} → ${candidate}`);

    // Push vote event to web clients via SSE
    broadcastSSE("vote_cast", {
      type: "vote_cast",
      uid: normalizedUid,
      candidate,
      timestamp: new Date().toISOString(),
    });

    // Save vote to Supabase votes table
    try {
      const { error: voteError } = await supabase.from("votes").insert({
        rfid_uid: normalizedUid,
        candidate: candidate,
        verification_method: "rfid+eye",
      });
      if (voteError) {
        console.log(`⚠️  Supabase votes insert warning: ${voteError.message}`);
      } else {
        console.log(`☁️  Vote synced to Supabase`);
      }
    } catch (err) {
      console.log(`⚠️  Supabase votes insert failed: ${err.message}`);
    }

    // Update voter status in database (try both UID formats)
    const spacedUid = uidWithSpaces(uid);
    try {
      // Try unspaced first
      let { error: updateError } = await supabase
        .from("voters")
        .update({ voted: true })
        .eq("rfid_uid", normalizedUid);

      // If no rows matched, try spaced format
      if (updateError) {
        ({ error: updateError } = await supabase
          .from("voters")
          .update({ voted: true })
          .eq("rfid_uid", spacedUid));
      }

      if (updateError) {
        console.log(`⚠️  Supabase voter update warning: ${updateError.message}`);
      } else {
        console.log(`☁️  Voter status updated in Supabase (voted: true)`);
      }
    } catch (err) {
      console.log(`⚠️  Supabase voter update failed: ${err.message}`);
    }

    // Audit log
    logAudit("vote_cast", normalizedUid, null, `Voted for candidate: ${candidate}`);

    // Clear auth session after voting
    delete authSessions[uid];
    delete authSessions[normalizedUid];

    return res.json({ status: "vote saved" });
  } catch (err) {
    console.error(`❌ vote error: ${err.message}`);
    return res.status(500).json({ status: "error", message: err.message });
  }
});

// 7. Get vote results
app.get("/results", (req, res) => {
  try {
    const votes = JSON.parse(fs.readFileSync(VOTES_FILE, "utf-8"));

    // Count votes per candidate
    const results = votes.reduce((acc, vote) => {
      acc[vote.candidate] = (acc[vote.candidate] || 0) + 1;
      return acc;
    }, {});

    return res.json({ status: "success", totalVotes: votes.length, results });
  } catch (err) {
    return res.status(500).json({ status: "error", message: err.message });
  }
});

// 8. Get all voters (admin)
app.get("/voters", async (req, res) => {
  try {
    const { data, error } = await supabase
      .from("voters")
      .select("*");

    if (error) {
      return res.status(500).json({ status: "error", message: error.message });
    }

    return res.json({ status: "success", voters: data });
  } catch (err) {
    return res.status(500).json({ status: "error", message: err.message });
  }
});

// 9. Health check (for serial bridge connectivity test)
app.get("/health", (req, res) => {
  return res.json({
    status: "ok",
    uptime: process.uptime(),
    activeSessions: Object.keys(authSessions).length,
  });
});

// 10. Reset voter status (for testing — resets voted status)
app.post("/reset-voter", async (req, res) => {
  try {
    const { uid } = req.body;
    if (!uid) {
      return res.status(400).json({ status: "error", message: "UID is required" });
    }

    const spacedUid = uidWithSpaces(uid);
    const normalizedUid = uidWithoutSpaces(uid);

    // Reset in Supabase (try both formats)
    let { error } = await supabase
      .from("voters")
      .update({ voted: false })
      .eq("rfid_uid", spacedUid);

    if (error) {
      // Try unspaced
      ({ error } = await supabase
        .from("voters")
        .update({ voted: false })
        .eq("rfid_uid", normalizedUid));
    }

    if (error) {
      return res.json({ status: "error", message: error.message });
    }

    // Reset in local votes.json
    let votes = [];
    try {
      votes = JSON.parse(fs.readFileSync(VOTES_FILE, "utf-8"));
    } catch (e) { votes = []; }

    votes = votes.filter(v => uidWithoutSpaces(v.uid) !== normalizedUid);
    fs.writeFileSync(VOTES_FILE, JSON.stringify(votes, null, 2));

    // Clear auth session
    delete authSessions[uid];
    delete authSessions[normalizedUid];

    console.log(`🔄 Voter ${uid} reset (voted → false)`);

    broadcastSSE("voter_reset", {
      type: "voter_reset",
      uid,
      timestamp: Date.now(),
    });

    return res.json({ status: "success", message: `Voter ${uid} reset successfully` });
  } catch (err) {
    return res.status(500).json({ status: "error", message: err.message });
  }
});

// 11. Catch-all: serve index.html for SPA routing (Express 5 syntax)
app.get("/{*splat}", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

// ─── Start Server ───
const PORT = process.env.PORT || 3000;
app.listen(PORT, async () => {
  console.log(`\n🗳️  Smart Voters Verification System running on http://localhost:${PORT}`);
  console.log(`📡 RFID hardware endpoint: POST /rfid-scan`);
  console.log(`📡 Real-time events:      GET  /events (SSE)`);
  console.log(`🌐 Web dashboard: http://localhost:${PORT}\n`);

  // Test Supabase connection
  await testSupabaseConnection();
});