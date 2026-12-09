require("dotenv").config();

const fs = require("node:fs");
const path = require("node:path");
const {
  readLegacyRecords,
  readLocalCsvRecords,
  writeSqlServerRecords,
  validateRecordCapacity,
  isGoogleSheetEnabled
} = require("../server/googleSheets");
const { ensureDatabaseSchema, isDatabaseConfigured } = require("../server/db");

async function main() {
  const args = process.argv.slice(2);
  const sourceArgument = args.find((argument) => argument.startsWith("--source="));
  const source = sourceArgument ? sourceArgument.slice("--source=".length) : "csv";
  const apply = args.includes("--apply");
  if (!["csv", "google"].includes(source)) {
    throw new Error("Choose --source=csv or --source=google.");
  }
  if (!isDatabaseConfigured()) {
    throw new Error("Configure DB_SERVER, DB_NAME, DB_USER, and DB_PASSWORD before migrating.");
  }
  if (source === "google" && !isGoogleSheetEnabled) {
    throw new Error("Google Sheets credentials are not configured.");
  }
  if (source === "csv") {
    const csvPath = process.env.REALTORS_CSV_PATH || path.join(__dirname, "..", "server", "realtors.csv");
    if (!fs.existsSync(csvPath)) {
      throw new Error(`CSV source file does not exist: ${csvPath}`);
    }
  }

  const sourceRecords = source === "google"
    ? await readLegacyRecords({ strict: true })
    : readLocalCsvRecords({ strict: true });
  const records = validateRecordCapacity(sourceRecords);
  if (!records.length) throw new Error("The selected source contains no Realtor records.");

  if (!apply) {
    console.log(`Dry run: ${records.length} Realtor record(s) are ready to migrate from ${source}.`);
    console.log("The SQL table was not changed. Add --apply to perform the replacement.");
    return;
  }

  await ensureDatabaseSchema();
  await writeSqlServerRecords(records);
  console.log(`Migrated ${records.length} Realtor record(s) from ${source} to SQL Server.`);
}

main().catch((error) => {
  console.error("Realtor migration failed.", error);
  process.exitCode = 1;
});
