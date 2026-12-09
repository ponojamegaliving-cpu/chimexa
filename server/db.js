const fs = require("node:fs/promises");
const path = require("node:path");
const sql = require("mssql");
require("dotenv").config();

const dbConfig = {
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  server: process.env.DB_SERVER,
  database: process.env.DB_NAME,
  port: Number(process.env.DB_PORT || 1433),
  options: {
    encrypt: process.env.DB_ENCRYPT !== "false",
    trustServerCertificate: process.env.DB_TRUST_SERVER_CERTIFICATE === "true"
  },
  pool: {
    max: Number(process.env.DB_POOL_MAX || 10),
    min: 0,
    idleTimeoutMillis: 30_000
  }
};

let poolPromise;

function isDatabaseConfigured() {
  return Boolean(dbConfig.server && dbConfig.database && dbConfig.user && dbConfig.password);
}

async function connectDB() {
  if (!isDatabaseConfigured()) {
    const error = new Error("SQL Server is not configured. Set DB_SERVER, DB_NAME, DB_USER, and DB_PASSWORD.");
    error.status = 503;
    throw error;
  }

  if (!poolPromise) {
    poolPromise = sql.connect(dbConfig).catch((error) => {
      poolPromise = null;
      throw error;
    });
  }
  return poolPromise;
}

async function ensureDatabaseSchema() {
  const pool = await connectDB();
  const migrationDirectory = path.join(__dirname, "migrations");
  const migrationFiles = (await fs.readdir(migrationDirectory))
    .filter((name) => /^\d+_.+\.sql$/i.test(name))
    .sort();
  for (const migrationFile of migrationFiles) {
    const migration = await fs.readFile(path.join(migrationDirectory, migrationFile), "utf8");
    await pool.request().batch(migration);
  }
}

async function checkDatabaseHealth() {
  const pool = await connectDB();
  await pool.request().query("SELECT 1 AS [ok]");
}

module.exports = { sql, dbConfig, connectDB, ensureDatabaseSchema, checkDatabaseHealth, isDatabaseConfigured };
