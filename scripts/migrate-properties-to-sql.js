require("dotenv").config();

const fs = require("node:fs/promises");
const path = require("node:path");
const { officialProperties, writeProperties } = require("../server/properties");
const { ensureDatabaseSchema, isDatabaseConfigured } = require("../server/db");

async function main() {
  const apply = process.argv.includes("--apply");
  if (!isDatabaseConfigured()) {
    throw new Error("Configure DB_SERVER, DB_NAME, DB_USER, and DB_PASSWORD before migrating.");
  }

  const sourcePath = process.env.PROPERTIES_FILE_PATH || path.join(__dirname, "..", "server", "properties.json");
  let parsed;
  try {
    parsed = JSON.parse(await fs.readFile(sourcePath, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") throw new Error(`Property JSON source file does not exist: ${sourcePath}`);
    throw new Error(`Unable to read property source JSON: ${error.message}`);
  }
  if (!Array.isArray(parsed)) throw new Error("Property source JSON must contain an array.");

  const officialIds = new Set(officialProperties.map((property) => property.id));
  const submissions = parsed.filter((property) =>
    property && typeof property === "object" && property.isDemo !== true &&
    property.isOfficial !== true && !officialIds.has(property.id)
  );
  if (submissions.some((property) => !property.id || typeof property.id !== "string")) {
    throw new Error("Every submitted property must have a string ID.");
  }

  if (!apply) {
    console.log(`Dry run: ${submissions.length} submitted property record(s) are ready to migrate.`);
    console.log("The SQL table was not changed. Add --apply to perform the replacement.");
    return;
  }

  await ensureDatabaseSchema();
  await writeProperties([...officialProperties, ...submissions]);
  console.log(`Migrated ${submissions.length} submitted property record(s) to SQL Server.`);
}

main().catch((error) => {
  console.error("Property migration failed.", error);
  process.exitCode = 1;
});
