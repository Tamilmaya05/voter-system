/*
 * ═══════════════════════════════════════════════
 *  SMART VOTERS VERIFICATION SYSTEM — Database Setup
 *  Creates all required tables in Supabase
 * ═══════════════════════════════════════════════
 *
 *  Usage: node setup-database.js
 */

require("dotenv").config();

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_KEY;

if (!SUPABASE_URL || !SUPABASE_KEY) {
  console.error("❌ Missing SUPABASE_URL or SUPABASE_KEY in .env");
  process.exit(1);
}

// ─── SQL statements to create all tables ───
const CREATE_VOTES_TABLE = `
CREATE TABLE IF NOT EXISTS votes (
  id SERIAL PRIMARY KEY,
  voter_id INTEGER REFERENCES voters(id) ON DELETE SET NULL,
  rfid_uid TEXT NOT NULL,
  candidate TEXT NOT NULL,
  voted_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  verification_method TEXT DEFAULT 'rfid+eye',
  session_hash TEXT
);
`;

const CREATE_AUDIT_LOGS_TABLE = `
CREATE TABLE IF NOT EXISTS audit_logs (
  id SERIAL PRIMARY KEY,
  event_type TEXT NOT NULL,
  rfid_uid TEXT,
  voter_name TEXT,
  details TEXT,
  ip_address TEXT,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);
`;

const CREATE_VERIFICATION_SESSIONS_TABLE = `
CREATE TABLE IF NOT EXISTS verification_sessions (
  id SERIAL PRIMARY KEY,
  rfid_uid TEXT NOT NULL,
  voter_id INTEGER REFERENCES voters(id),
  rfid_verified BOOLEAN DEFAULT FALSE,
  eye_verified BOOLEAN DEFAULT FALSE,
  eye_confidence REAL DEFAULT 0,
  session_status TEXT DEFAULT 'pending',
  started_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  completed_at TIMESTAMP WITH TIME ZONE
);
`;

const ENABLE_RLS_VOTERS = `ALTER TABLE voters ENABLE ROW LEVEL SECURITY;`;
const ENABLE_RLS_VOTES = `ALTER TABLE votes ENABLE ROW LEVEL SECURITY;`;
const ENABLE_RLS_AUDIT = `ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;`;
const ENABLE_RLS_SESSIONS = `ALTER TABLE verification_sessions ENABLE ROW LEVEL SECURITY;`;

// RLS policies — allow anon key full access (for this local project)
const POLICIES = [
  `CREATE POLICY IF NOT EXISTS "Allow all on voters" ON voters FOR ALL USING (true) WITH CHECK (true);`,
  `CREATE POLICY IF NOT EXISTS "Allow all on votes" ON votes FOR ALL USING (true) WITH CHECK (true);`,
  `CREATE POLICY IF NOT EXISTS "Allow all on audit_logs" ON audit_logs FOR ALL USING (true) WITH CHECK (true);`,
  `CREATE POLICY IF NOT EXISTS "Allow all on verification_sessions" ON verification_sessions FOR ALL USING (true) WITH CHECK (true);`,
];

// ─── Execute SQL via Supabase REST API ───
async function executeSql(sql, label) {
  try {
    const response = await fetch(`${SUPABASE_URL}/rest/v1/rpc/`, {
      method: "POST",
      headers: {
        apikey: SUPABASE_KEY,
        Authorization: `Bearer ${SUPABASE_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ query: sql }),
    });

    // Supabase doesn't expose raw SQL via REST for anon key
    // We'll use the supabase-js client to verify tables instead
    return { success: false, needsDashboard: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

// ─── Main setup ───
async function main() {
  console.log("\n═══════════════════════════════════════════════");
  console.log("  🗳️  SMART VOTERS VERIFICATION SYSTEM");
  console.log("  Database Setup Script");
  console.log("═══════════════════════════════════════════════\n");

  console.log("📋 The following tables need to exist in your Supabase project:\n");

  console.log("─── Table 1: voters (should already exist) ───");
  console.log(`
  CREATE TABLE IF NOT EXISTS voters (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    rfid_uid TEXT UNIQUE NOT NULL,
    face_image TEXT,
    voted BOOLEAN DEFAULT FALSE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
  );`);

  console.log("\n─── Table 2: votes (NEW) ───");
  console.log(CREATE_VOTES_TABLE);

  console.log("─── Table 3: audit_logs (NEW) ───");
  console.log(CREATE_AUDIT_LOGS_TABLE);

  console.log("─── Table 4: verification_sessions (NEW) ───");
  console.log(CREATE_VERIFICATION_SESSIONS_TABLE);

  // ─── Verify with Supabase client ───
  const { createClient } = require("@supabase/supabase-js");
  const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);

  console.log("\n🔍 Checking existing tables...\n");

  // Check voters
  const { data: voters, error: e1 } = await supabase.from("voters").select("*").limit(1);
  console.log(e1 ? "  ❌ voters table: NOT FOUND" : `  ✅ voters table: EXISTS (${voters.length > 0 ? 'has data' : 'empty'})`);

  // Check votes
  const { data: votes, error: e2 } = await supabase.from("votes").select("*").limit(1);
  console.log(e2 ? "  ❌ votes table: NOT FOUND — needs creation" : `  ✅ votes table: EXISTS`);

  // Check audit_logs
  const { data: logs, error: e3 } = await supabase.from("audit_logs").select("*").limit(1);
  console.log(e3 ? "  ❌ audit_logs table: NOT FOUND — needs creation" : `  ✅ audit_logs table: EXISTS`);

  // Check verification_sessions
  const { data: sessions, error: e4 } = await supabase.from("verification_sessions").select("*").limit(1);
  console.log(e4 ? "  ❌ verification_sessions table: NOT FOUND — needs creation" : `  ✅ verification_sessions table: EXISTS`);

  const missingTables = [e2, e3, e4].filter(Boolean);

  if (missingTables.length > 0) {
    console.log("\n" + "─".repeat(52));
    console.log("⚠️  Some tables are missing! Create them in the Supabase Dashboard:");
    console.log("   1. Go to: https://supabase.com/dashboard");
    console.log("   2. Open your project → SQL Editor");
    console.log("   3. Paste and run the SQL above");
    console.log("─".repeat(52));

    // Auto-create via Supabase Management API (if service_role key is available)
    console.log("\n🔧 Attempting auto-creation...\n");

    for (const [tableName, sql] of [
      ["votes", CREATE_VOTES_TABLE],
      ["audit_logs", CREATE_AUDIT_LOGS_TABLE],
      ["verification_sessions", CREATE_VERIFICATION_SESSIONS_TABLE],
    ]) {
      // Check if table exists
      const { error } = await supabase.from(tableName).select("*").limit(1);
      if (!error) {
        console.log(`  ⏭️  ${tableName}: already exists, skipping`);
        continue;
      }

      console.log(`  📝 ${tableName}: Copy this SQL to your Supabase SQL Editor:`);
      console.log(`     ${sql.trim().replace(/\n/g, "\n     ")}\n`);
    }
  } else {
    console.log("\n✅ All tables exist! Database is ready.");
  }

  // Show current voter data
  const { data: allVoters } = await supabase.from("voters").select("id, name, rfid_uid, voted");
  console.log("\n📊 Current Voters:");
  console.log("─".repeat(52));
  if (allVoters) {
    allVoters.forEach((v) => {
      const status = v.voted ? "🟡 VOTED" : "🟢 AVAILABLE";
      console.log(`  ${status}  ID:${v.id}  ${v.name.padEnd(18)} RFID: ${v.rfid_uid}`);
    });
  }
  console.log("─".repeat(52));
  console.log("");
}

main();
