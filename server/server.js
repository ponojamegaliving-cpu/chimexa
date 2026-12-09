const express = require("express");
const cors = require("cors");
const path = require("path");
const dotenv = require("dotenv");

dotenv.config();
const { router: apiRoutes } = require("./routes");
const { ensureDatabaseSchema, checkDatabaseHealth, isDatabaseConfigured } = require("./db");
const { isSessionSecretConfigured } = require("./auth");
const { isTwilioConfigured, normalizePhone } = require("./sms");

const app = express();
const PORT = Number(process.env.PORT) || 5000;
const HOST = process.env.HOST || "0.0.0.0";
if (process.env.TRUST_PROXY) app.set("trust proxy", Number(process.env.TRUST_PROXY) || process.env.TRUST_PROXY);

const allowedOrigins = new Set(
  String(process.env.CORS_ORIGINS || "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean)
);

app.use(cors({
  origin(origin, callback) {
    callback(null, !origin || allowedOrigins.has(origin));
  },
  credentials: true
}));
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  if (process.env.NODE_ENV === "production") {
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
  next();
});
app.use(express.json({ limit: "10mb" }));
app.use(express.static(path.join(__dirname, "../public")));
app.use("/vendor/tesseract", express.static(path.join(__dirname, "../node_modules/tesseract.js/dist")));
app.use("/vendor/tesseract-core", express.static(path.join(__dirname, "../node_modules/tesseract.js-core")));
app.use("/vendor/tessdata/eng", express.static(path.join(__dirname, "../node_modules/@tesseract.js-data/eng")));
app.use("/api", (req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});
app.use("/api/v1", apiRoutes);
app.use("/api", apiRoutes);

app.get("/health/live", (req, res) => {
  res.json({ status: "ok" });
});

app.get("/health/ready", async (req, res) => {
  if (process.env.NODE_ENV === "production" &&
      (!process.env.ADMIN_NAME || !process.env.ADMIN_PASSWORD || process.env.ADMIN_PASSWORD.length < 12 ||
        !isSessionSecretConfigured() || !isTwilioConfigured() ||
        !/^\+[1-9]\d{7,14}$/.test(normalizePhone(process.env.ADMIN_PHONE)))) {
    return res.status(503).json({ status: "not_ready", error: "Administrator or session security settings are incomplete." });
  }
  if (!isDatabaseConfigured()) {
    if (process.env.NODE_ENV === "production") {
      return res.status(503).json({ status: "not_ready", error: "SQL Server is not configured." });
    }
    return res.json({ status: "ready", storage: "legacy" });
  }

  try {
    await checkDatabaseHealth();
    return res.json({ status: "ready", storage: "sqlserver" });
  } catch (error) {
    console.error("Readiness check failed.", error);
    return res.status(503).json({ status: "not_ready", error: "SQL Server is unavailable." });
  }
});

app.get("/admin", (req, res) => {
  res.sendFile(path.join(__dirname, "../public/admin.html"));
});

app.get("/properties/manage", (req, res) => {
  res.sendFile(path.join(__dirname, "../public/property-admin.html"));
});

app.get("/admin/operations", (req, res) => {
  res.sendFile(path.join(__dirname, "../public/admin-operations.html"));
});

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "../public/index.html"));
});

async function startServer() {
  if (isDatabaseConfigured()) await ensureDatabaseSchema();
  app.listen(PORT, HOST, () => {
    console.log(`App running on http://${HOST}:${PORT}`);
  });
}

startServer().catch((error) => {
  console.error("App startup failed.", error);
  process.exitCode = 1;
});
