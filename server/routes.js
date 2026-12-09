const express = require("express");
const { timingSafeEqual } = require("node:crypto");
const { readRecords, writeRecords, normalize, importCsvRecords } = require("./googleSheets");
const { REALTOR_FORM_FIELDS, extractRegistrationForm } = require("./registrationFormVision");
const {
  readProperties,
  updateProperties,
  filterProperties,
  createProperty,
  updatePropertyStatus,
  deleteProperty
} = require("./properties");
const { setSessionCookie, clearSessionCookie, requireRole, readSession, isSessionSecretConfigured } = require("./auth");
const { normalizePhone, requestLoginCode, verifyLoginCode, isTwilioConfigured, sendSms } = require("./sms");
const { isDatabaseConfigured } = require("./db");
const {
  writeAuditLog,
  listAuditLogs,
  listLeads,
  createLead,
  updateLead,
  listLedgerEntries,
  createLedgerEntry,
  updateLedgerStatus
} = require("./adminData");

const router = express.Router();
const ADMIN_NAME = process.env.ADMIN_NAME || "";
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "";
const OLLAMA_VISION_MODEL = process.env.OLLAMA_VISION_MODEL || "qwen2.5vl:3b";
const adminLoginAttempts = new Map();

function getOllamaHost() {
  return (process.env.OLLAMA_HOST || "http://127.0.0.1:11434").replace(/\/$/, "");
}

function getOpenAiApiKey() {
  return process.env.OPENAI_API_KEY || "";
}

function getOpenAiModel() {
  return process.env.OPENAI_MODEL || "gpt-4o-mini";
}
const imageExtractionRequests = new Map();
const formScreeningRequests = new Map();
const propertySubmissionRequests = new Map();
const registrationRequests = new Map();

function isImageExtractionRateLimited(req) {
  const now = Date.now();
  const address = req.ip || req.socket?.remoteAddress || "unknown";
  const current = imageExtractionRequests.get(address);

  if (!current || current.expiresAt <= now) {
    imageExtractionRequests.set(address, { count: 1, expiresAt: now + 60_000 });
    return false;
  }
  if (current.count >= 10) return true;

  current.count += 1;
  return false;
}

async function askAiAssistant(records, prompt) {
  const cleanedPrompt = String(prompt || "").trim();
  if (!cleanedPrompt) {
    const error = new Error("A message is required.");
    error.status = 400;
    throw error;
  }

  const recordsForContext = Array.isArray(records) ? records.slice(0, 50) : [];
  const recordContext = recordsForContext.length
    ? JSON.stringify(recordsForContext, null, 2)
    : "No realtor records are available yet.";

  const aiChatProvider = process.env.AI_CHAT_PROVIDER || "ollama";
  if (aiChatProvider === "openai") {
    const openAiApiKey = getOpenAiApiKey();
    if (!openAiApiKey) {
      const error = new Error("OPENAI_API_KEY is required when AI_CHAT_PROVIDER is set to openai.");
      error.status = 503;
      throw error;
    }

    const response = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${openAiApiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model: getOpenAiModel(),
        temperature: 0.3,
        messages: [
          {
            role: "system",
            content: "You are an AI assistant for a realtor referral app. Use the supplied records as context, answer concisely, and do not invent facts. If the data is missing, say so clearly."
          },
          {
            role: "user",
            content: `Current realtor records:\n${recordContext}\n\nUser request: ${cleanedPrompt}`
          }
        ]
      })
    });

    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(payload?.error?.message || "ChatGPT is unavailable right now.");
      error.status = response.status || 500;
      throw error;
    }

    const answer = payload?.choices?.[0]?.message?.content?.trim();
    if (!answer) {
      throw new Error("ChatGPT returned an empty answer.");
    }

    return answer;
  }

  if (aiChatProvider !== "ollama") {
    const error = new Error("AI_CHAT_PROVIDER must be set to ollama or openai.");
    error.status = 503;
    throw error;
  }

  let ollamaResponse;
  try {
    ollamaResponse = await fetch(`${getOllamaHost()}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(180_000),
      body: JSON.stringify({
        model: process.env.OLLAMA_CHAT_MODEL || "qwen2.5vl:3b",
        stream: false,
        messages: [
          {
            role: "user",
            content: `Use these realtor records as context, then answer the question.\n\nRecords:\n${recordContext}\n\nQuestion: ${cleanedPrompt}`
          }
        ]
      })
    });
  } catch (cause) {
    const error = new Error(cause.name === "TimeoutError"
      ? "Local AI took too long to respond. The model may still be loading; try again."
      : "Local Ollama is unavailable. Start Ollama and try again.");
    error.status = 503;
    throw error;
  }

  const ollamaPayload = await ollamaResponse.json().catch(() => ({}));
  if (!ollamaResponse.ok) {
    const error = new Error(ollamaPayload?.error || "AI assistant is unavailable. Add an OpenAI API key or start Ollama.");
    error.status = 503;
    throw error;
  }

  const answer = ollamaPayload?.message?.content?.trim();
  if (!answer) {
    throw new Error("No answer returned by the local AI model.");
  }

  return answer;
}

async function extractRealtorImage(imageData) {
  const imageMatch = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/i.exec(String(imageData || ""));
  if (!imageMatch) {
    const error = new Error("Upload a JPEG, PNG, or WebP image.");
    error.status = 400;
    throw error;
  }

  const imageBuffer = Buffer.from(imageMatch[2], "base64");
  if (!imageBuffer.length || imageBuffer.length > 5 * 1024 * 1024) {
    const error = new Error("The image must be smaller than 5 MB.");
    error.status = 413;
    throw error;
  }

  const prompt = [
    "Read this realtor registration form image and extract only information visibly written or printed.",
    "Return one JSON object using exactly the requested field names and string values.",
    "Use an empty string when a value is absent or unclear. Do not guess. Preserve leading zeroes in phone and account numbers.",
    "Write dates as YYYY-MM-DD only when unambiguous; otherwise use the visible date text.",
    `Fields: ${REALTOR_FORM_FIELDS.join(" | ")}`
  ].join(" ");

  let response;
  try {
    response = await fetch(`${getOllamaHost()}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(120_000),
      body: JSON.stringify({
        model: OLLAMA_VISION_MODEL,
        stream: false,
        format: "json",
        options: { temperature: 0 },
        messages: [{ role: "user", content: prompt, images: [imageMatch[2]] }]
      })
    });
  } catch (cause) {
    const error = new Error(cause.name === "TimeoutError"
      ? "Local AI took too long to read this image. Try again or use local OCR."
      : "Local AI is unavailable. Start Ollama and try again.");
    error.status = 503;
    throw error;
  }

  if (!response.ok) {
    const error = new Error(response.status === 404
      ? `The ${OLLAMA_VISION_MODEL} model is not available in Ollama.`
      : "Local AI could not process this image.");
    error.status = 503;
    throw error;
  }

  const result = await response.json();
  let parsed;
  try {
    parsed = JSON.parse(result.message?.content || "{}");
  } catch {
    const error = new Error("Local AI returned unreadable results. Try another photo.");
    error.status = 502;
    throw error;
  }

  const values = {};
  REALTOR_FORM_FIELDS.forEach((field) => {
    const value = parsed[field];
    values[field] = value === null || value === undefined ? "" : String(value).trim();
  });
  return values;
}

function isFormScreeningRateLimited(req) {
  const now = Date.now();
  const address = req.ip || req.socket?.remoteAddress || "unknown";
  for (const [key, request] of formScreeningRequests) {
    if (request.expiresAt <= now) formScreeningRequests.delete(key);
  }

  const current = formScreeningRequests.get(address);
  if (!current || current.expiresAt <= now) {
    formScreeningRequests.set(address, { count: 1, expiresAt: now + 60_000 });
    return false;
  }
  if (current.count >= 5) return true;

  current.count += 1;
  return false;
}

function generateNextRealtorId(rows) {
  const ids = (rows || [])
    .map((row) => row["REALTOR ID NO"])
    .filter((id) => typeof id === "string" && /^R-\d+$/.test(id.trim()))
    .map((id) => Number(id.trim().replace(/^R-/, "")))
    .filter((value) => Number.isFinite(value));

  const nextNumber = ids.length ? Math.max(...ids, 1000) + 1 : 1001;
  return `R-${nextNumber}`;
}

function isValidAdminCredentials(adminName, adminPassword) {
  if (!ADMIN_NAME || !ADMIN_PASSWORD) return false;
  const submittedPassword = Buffer.from(String(adminPassword || ""));
  const configuredPassword = Buffer.from(ADMIN_PASSWORD);
  return normalize(adminName) === normalize(ADMIN_NAME) &&
    submittedPassword.length === configuredPassword.length &&
    timingSafeEqual(submittedPassword, configuredPassword);
}

function isAdminLoginRateLimited(req) {
  const now = Date.now();
  for (const [key, attempt] of adminLoginAttempts) {
    if (attempt.expiresAt <= now) adminLoginAttempts.delete(key);
  }
  const address = req.ip || req.socket?.remoteAddress || "unknown";
  const current = adminLoginAttempts.get(address);
  if (!current || current.expiresAt <= now) {
    adminLoginAttempts.set(address, { count: 1, expiresAt: now + 60_000 });
    return false;
  }
  if (current.count >= 10) return true;
  current.count += 1;
  return false;
}

function validateRealtorProfilePhoto(record) {
  const photo = String(record["PROFILE PHOTO"] || "").trim();
  if (!photo) return;

  if (/^https?:\/\//i.test(photo)) {
    try {
      const parsed = new URL(photo);
      if (!parsed.protocol || !/\.(png|jpe?g|gif|webp|bmp)(?:$|\?)/i.test(parsed.href)) {
        throw new Error();
      }
      return;
    } catch {
      const error = new Error("PROFILE PHOTO must be an image URL or uploaded image.");
      error.status = 400;
      throw error;
    }
  }

  const match = /^data:image\/(jpeg|png|gif|webp);base64,[A-Za-z0-9+/=]+$/i.exec(photo);
  if (!match || photo.length > 7 * 1024 * 1024) {
    const error = new Error("PROFILE PHOTO must be a JPEG, PNG, GIF, or WebP image smaller than 5 MB.");
    error.status = 400;
    throw error;
  }
}

async function createRealtorRecord(input) {
  const record = { ...(input || {}) };
  const records = await readRecords();

  try {
    validateRealtorProfilePhoto(record);
  } catch (error) {
    return { status: error.status || 400, body: { error: error.message } };
  }

  if (!record["REALTORS NAME"] || !record["REALTOR PHONE NO"]) {
    return { status: 400, body: { error: "REALTORS NAME and REALTOR PHONE NO are required" } };
  }

  if (!record["REALTOR ID NO"] || !/^R-\d+$/.test(String(record["REALTOR ID NO"]).trim())) {
    record["REALTOR ID NO"] = generateNextRealtorId(records);
  }

  const duplicate = records.find((entry) => {
    return normalize(entry["REALTOR PHONE NO"]) === normalize(record["REALTOR PHONE NO"]) ||
      normalize(entry["REALTOR EMAIL ADDRESS"]) === normalize(record["REALTOR EMAIL ADDRESS"] || "");
  });

  if (duplicate) {
    return { status: 409, body: { error: "A realtor with this phone number or email already exists" } };
  }

  records.push(record);
  const saved = await writeRecords(records);
  if (!saved) {
    return { status: 500, body: { error: "The Realtor record could not be saved." } };
  }
  return { status: 201, body: { record } };
}

function resolveLoginUser(records, loginValue, role) {
  const matcher = normalize(loginValue || "");

  if (!matcher) {
    return null;
  }

  if (role === "referrer") {
    const referrerMatch = records.find((record) => normalizePhone(record["REFEREE PHONE NO"]) === normalizePhone(matcher));
    if (!referrerMatch) {
      return null;
    }

    return {
      role: "referrer",
      name: referrerMatch["REFEREE NAME"] || "Referrer",
      phone: referrerMatch["REFEREE PHONE NO"],
      email: referrerMatch["REFEREE EMAIL ADDRESS"] || "",
      refereePhone: referrerMatch["REFEREE PHONE NO"]
    };
  }

  const realtorMatch = records.find((record) => {
    return normalizePhone(record["REALTOR PHONE NO"]) === normalizePhone(matcher) ||
      normalize(record["REALTOR EMAIL ADDRESS"]) === matcher;
  });

  if (!realtorMatch) {
    return null;
  }

  return {
    role: role || "realtor",
    name: realtorMatch["REALTORS NAME"],
    phone: realtorMatch["REALTOR PHONE NO"],
    email: realtorMatch["REALTOR EMAIL ADDRESS"],
    refereePhone: realtorMatch["REFEREE PHONE NO"]
  };
}

function getReferrerRows(records, phone) {
  const referrerPhone = normalize(phone || "");

  return (records || [])
    .filter((record) => normalize(record["REFEREE PHONE NO"]) === referrerPhone)
    .map((record) => ({
      "REALTORS NAME": record["REALTORS NAME"],
      "REALTOR PHONE NO": record["REALTOR PHONE NO"]
    }));
}

function maskSensitiveAccount(value) {
  const account = String(value || "").trim();
  if (!account) return "";
  if (account.length <= 4) return "****";
  return `${"*".repeat(Math.min(8, account.length - 4))}${account.slice(-4)}`;
}

function maskRealtorSensitiveFields(record) {
  return {
    ...record,
    "BANK A/C NO": maskSensitiveAccount(record["BANK A/C NO"]),
    "REFEREE BANK A/C NO": maskSensitiveAccount(record["REFEREE BANK A/C NO"])
  };
}

function isPropertySubmissionRateLimited(req) {
  const now = Date.now();
  const address = req.ip || req.socket?.remoteAddress || "unknown";
  for (const [key, request] of propertySubmissionRequests) {
    if (request.expiresAt <= now) propertySubmissionRequests.delete(key);
  }

  function isPublicRegistrationRateLimited(req) {
    const now = Date.now();
    const address = req.ip || req.socket?.remoteAddress || "unknown";
    for (const [key, request] of registrationRequests) {
      if (request.expiresAt <= now) registrationRequests.delete(key);
    }
    const current = registrationRequests.get(address);
    if (!current || current.expiresAt <= now) {
      registrationRequests.set(address, { count: 1, expiresAt: now + 60 * 60_000 });
      return false;
    }
    if (current.count >= 10) return true;
    current.count += 1;
    return false;
  }

  const current = propertySubmissionRequests.get(address);
  if (!current || current.expiresAt <= now) {
    propertySubmissionRequests.set(address, { count: 1, expiresAt: now + 60_000 });
    return false;
  }
  if (current.count >= 5) return true;
  current.count += 1;
  return false;
}

function sendPropertyError(res, error, fallback) {
  const status = error.status || 500;
  if (status >= 500) console.error(fallback, error);
  return res.status(status).json({ error: error.message || fallback });
}

async function notifyBySms(phone, message) {
  if (!isTwilioConfigured()) return { notificationWarning: "SMS notifications are not configured." };
  try {
    await sendSms(normalizePhone(phone), message);
    return {};
  } catch (error) {
    console.error("SMS notification failed.", error);
    return { notificationWarning: error.message || "SMS notification could not be sent." };
  }
}

async function notifyRealtorById(realtorId, message) {
  try {
    const records = await readRecords();
    const realtor = records.find((record) => normalize(record["REALTOR ID NO"]) === normalize(realtorId));
    if (!realtor) return { notificationWarning: "The record was saved, but the assigned Realtor could not be found for SMS." };
    return await notifyBySms(realtor["REALTOR PHONE NO"], message);
  } catch (error) {
    console.error("Unable to look up the assigned Realtor for SMS.", error);
    return { notificationWarning: "The record was saved, but its SMS notification could not be sent." };
  }
}

async function auditAction(actor, actionName, entityType, entityId, details = {}) {
  if (!isDatabaseConfigured()) return {};
  try {
    await writeAuditLog(actor, actionName, entityType, entityId, details);
    return {};
  } catch (error) {
    console.error("Audit log write failed after a completed operation.", error);
    return { auditWarning: "The change was saved, but its audit event could not be recorded." };
  }
}

router.get("/properties", async (req, res) => {
  try {
    const properties = await readProperties();
    return res.json({ properties: filterProperties(properties, req.query) });
  } catch (error) {
    return sendPropertyError(res, error, "Unable to load property listings.");
  }
});

router.post("/properties/submissions", requireRole("realtor"), async (req, res) => {
  if (isPropertySubmissionRateLimited(req)) {
    return res.status(429).json({ error: "Too many property submissions. Try again in a minute." });
  }

  try {
    const realtorPhone = normalizePhone(req.user.phone);
    const records = await readRecords();
    const realtor = records.find((record) => normalizePhone(record["REALTOR PHONE NO"]) === realtorPhone);
    if (!realtor) {
      return res.status(403).json({ error: "Only registered realtors can submit property listings." });
    }

    const property = createProperty(req.body?.property, {
      name: realtor["REALTORS NAME"],
      phone: realtor["REALTOR PHONE NO"],
      email: realtor["REALTOR EMAIL ADDRESS"]
    }, "pending");
    await updateProperties((properties) => {
      properties.push(property);
      return property;
    });
    const notification = await notifyBySms(
      realtor["REALTOR PHONE NO"],
      `Your listing "${property.title.slice(0, 100)}" was submitted for administrator review.`
    );
    const audit = await auditAction(req.user, "property.submitted", "property", property.id, { status: property.status });
    return res.status(201).json({
      property,
      message: "Your listing was submitted for review and is not yet public.",
      ...notification,
      ...audit
    });
  } catch (error) {
    return sendPropertyError(res, error, "Unable to submit this property listing.");
  }
});

router.post("/properties/admin/list", requireRole("admin"), async (req, res) => {
  try {
    return res.json({ properties: await readProperties() });
  } catch (error) {
    return sendPropertyError(res, error, "Unable to load property listings.");
  }
});

router.post("/properties/admin", requireRole("admin"), async (req, res) => {
  try {
    const property = createProperty(req.body?.property, {
      name: req.body?.agentName,
      phone: req.body?.agentPhone,
      email: req.body?.agentEmail
    }, "approved");
    await updateProperties((properties) => {
      properties.push(property);
      return property;
    });
    const notification = property.agentPhone
      ? await notifyBySms(property.agentPhone, `Your land listing "${property.title.slice(0, 100)}" was published.`)
      : {};
    const audit = await auditAction(req.user, "property.published", "property", property.id, { status: property.status });
    return res.status(201).json({ property, ...notification, ...audit });
  } catch (error) {
    return sendPropertyError(res, error, "Unable to publish this property listing.");
  }
});

router.post("/properties/admin/:id/review", requireRole("admin"), async (req, res) => {
  const { status } = req.body || {};
  try {
    const property = await updateProperties((properties) => updatePropertyStatus(properties, req.params.id, status));
    if (!property) return res.status(404).json({ error: "Property listing not found." });
    const notification = property.agentPhone
      ? await notifyBySms(property.agentPhone, `Your land listing "${property.title.slice(0, 100)}" was ${property.status}.`)
      : {};
    const audit = await auditAction(req.user, "property.reviewed", "property", property.id, { status: property.status });
    return res.json({ property, ...notification, ...audit });
  } catch (error) {
    return sendPropertyError(res, error, "Unable to review this property listing.");
  }
});

router.post("/properties/admin/:id/delete", requireRole("admin"), async (req, res) => {
  try {
    const deleted = await updateProperties((properties) => deleteProperty(properties, req.params.id));
    if (!deleted) return res.status(404).json({ error: "Property listing not found." });
    const audit = await auditAction(req.user, "property.deleted", "property", req.params.id);
    return res.json({ success: true, ...audit });
  } catch (error) {
    return sendPropertyError(res, error, "Unable to delete this property listing.");
  }
});

router.post("/login", async (req, res) => {
  const { role, adminName, adminPassword } = req.body || {};

  if (role === "admin") {
    if (isAdminLoginRateLimited(req)) {
      return res.status(429).json({ error: "Too many sign-in attempts. Try again in a minute." });
    }
    if (!ADMIN_NAME || !ADMIN_PASSWORD || !isSessionSecretConfigured() ||
        (process.env.NODE_ENV === "production" && ADMIN_PASSWORD.length < 12)) {
      return res.status(503).json({ error: "Administrator credentials and a strong session secret must be configured on the server." });
    }
    if (!isValidAdminCredentials(adminName, adminPassword)) {
      return res.status(401).json({ error: "Invalid admin name or password" });
    }
    const user = {
      role: "admin",
      name: ADMIN_NAME,
      phone: "ADMIN",
      email: "admin@local",
      refereePhone: ""
    };
    if (process.env.NODE_ENV === "production") {
      try {
        await requestLoginCode(process.env.ADMIN_PHONE, "admin", req.ip || req.socket?.remoteAddress, true);
        return res.json({ requiresVerification: true, message: "A verification code was sent to the administrator phone." });
      } catch (error) {
        return res.status(error.status || 500).json({ error: error.message || "Unable to send an administrator verification code." });
      }
    }

    adminLoginAttempts.delete(req.ip || req.socket?.remoteAddress || "unknown");
    setSessionCookie(res, user);
    return res.json({ user });
  }

  return res.status(410).json({ error: "Phone sign-in now requires an SMS verification code." });
});

router.post("/login/request-code", async (req, res) => {
  const { phone, role } = req.body || {};
  if (!["realtor", "referrer"].includes(role)) {
    return res.status(400).json({ error: "Choose Realtor or Referrer sign-in." });
  }
  try {
    const records = await readRecords();
    const normalizedPhone = normalizePhone(phone);
    const eligible = role === "realtor"
      ? records.some((record) => normalizePhone(record["REALTOR PHONE NO"]) === normalizedPhone)
      : records.some((record) => normalizePhone(record["REFEREE PHONE NO"]) === normalizedPhone);
    const result = await requestLoginCode(phone, role, req.ip || req.socket?.remoteAddress, eligible);
    return res.json(result);
  } catch (error) {
    return res.status(error.status || 500).json({ error: error.message || "Unable to request a verification code." });
  }
});

router.post("/login/verify-code", async (req, res) => {
  const { phone, role, code } = req.body || {};
  if (!["admin", "realtor", "referrer"].includes(role)) {
    return res.status(400).json({ error: "Choose a valid account role." });
  }
  try {
    if (role === "admin") {
      if (process.env.NODE_ENV !== "production" || !process.env.ADMIN_PHONE) {
        return res.status(400).json({ error: "Administrator verification is not available for this deployment." });
      }
      if (!verifyLoginCode(process.env.ADMIN_PHONE, role, code, req.ip || req.socket?.remoteAddress)) {
        return res.status(401).json({ error: "The verification code is invalid or expired." });
      }
      const user = {
        role: "admin",
        name: ADMIN_NAME,
        phone: "ADMIN",
        email: "admin@local",
        refereePhone: ""
      };
      adminLoginAttempts.delete(req.ip || req.socket?.remoteAddress || "unknown");
      setSessionCookie(res, user);
      return res.json({ user });
    }

    const records = await readRecords();
    if (!verifyLoginCode(phone, role, code, req.ip || req.socket?.remoteAddress)) {
      return res.status(401).json({ error: "The verification code is invalid or expired." });
    }
    const user = resolveLoginUser(records, phone, role);
    if (!user) return res.status(401).json({ error: "The verification code is invalid or expired." });
    setSessionCookie(res, user);
    return res.json({ user });
  } catch (error) {
    return res.status(error.status || 500).json({ error: error.message || "Unable to verify this code." });
  }
});

router.post("/logout", (req, res) => {
  clearSessionCookie(res);
  return res.json({ success: true });
});

router.get("/admin/audit", requireRole("admin"), async (req, res) => {
  try {
    const logs = await listAuditLogs(req.query.limit || 100);
    return res.json({ logs });
  } catch (error) {
    return res.status(error.status || 500).json({ error: error.message || "Unable to load audit logs." });
  }
});

router.get("/admin/leads", requireRole("admin"), async (req, res) => {
  try {
    return res.json({ leads: await listLeads(req.query.limit || 200) });
  } catch (error) {
    return res.status(error.status || 500).json({ error: error.message || "Unable to load leads." });
  }
});

router.post("/admin/leads", requireRole("admin"), async (req, res) => {
  try {
    if (req.body?.assignedRealtorId) {
      const records = await readRecords();
      const assignedExists = records.some((record) =>
        normalize(record["REALTOR ID NO"]) === normalize(req.body.assignedRealtorId)
      );
      if (!assignedExists) return res.status(400).json({ error: "Choose an existing Realtor ID for this assignment." });
    }
    const lead = await createLead(req.body, req.user);
    const notification = lead.AssignedRealtorId
      ? await notifyRealtorById(lead.AssignedRealtorId, "A new client lead has been assigned to you. Sign in to view the details.")
      : {};
    return res.status(201).json({ lead, ...notification, ...(lead.auditWarning ? { auditWarning: lead.auditWarning } : {}) });
  } catch (error) {
    return res.status(error.status || 500).json({ error: error.message || "Unable to create this lead." });
  }
});

router.patch("/admin/leads/:id", requireRole("admin"), async (req, res) => {
  try {
    const lead = await updateLead(req.params.id, req.body, req.user);
    if (!lead) return res.status(404).json({ error: "Lead not found." });
    return res.json({ lead, ...(lead.auditWarning ? { auditWarning: lead.auditWarning } : {}) });
  } catch (error) {
    return res.status(error.status || 500).json({ error: error.message || "Unable to update this lead." });
  }
});

router.get("/admin/ledger", requireRole("admin"), async (req, res) => {
  try {
    return res.json({ entries: await listLedgerEntries(req.query.realtorId, req.query.limit || 200) });
  } catch (error) {
    return res.status(error.status || 500).json({ error: error.message || "Unable to load payment records." });
  }
});

router.post("/admin/ledger", requireRole("admin"), async (req, res) => {
  try {
    const records = await readRecords();
    const realtorExists = records.some((record) =>
      normalize(record["REALTOR ID NO"]) === normalize(req.body?.realtorId)
    );
    if (!realtorExists) return res.status(400).json({ error: "Choose an existing Realtor ID." });
    const entry = await createLedgerEntry(req.body, req.user);
    return res.status(201).json({ entry, ...(entry.auditWarning ? { auditWarning: entry.auditWarning } : {}) });
  } catch (error) {
    return res.status(error.status || 500).json({ error: error.message || "Unable to create this payment record." });
  }
});

router.patch("/admin/ledger/:id/status", requireRole("admin"), async (req, res) => {
  try {
    const entry = await updateLedgerStatus(req.params.id, req.body?.status, req.user);
    if (!entry) return res.status(404).json({ error: "Payment record not found." });
    const notification = await notifyRealtorById(entry.RealtorId, "A payment or commission ledger entry was updated. Sign in to view it.");
    return res.json({ entry, ...notification, ...(entry.auditWarning ? { auditWarning: entry.auditWarning } : {}) });
  } catch (error) {
    return res.status(error.status || 500).json({ error: error.message || "Unable to update this payment record." });
  }
});

router.post("/realtors", async (req, res) => {
  if (!readSession(req) && isPublicRegistrationRateLimited(req)) {
    return res.status(429).json({ error: "Too many registration attempts. Try again later." });
  }
  try {
    const result = await createRealtorRecord(req.body);
    if (result.status === 201) {
      const record = result.body.record;
      const actor = readSession(req) || { name: record["REALTORS NAME"], role: "public_registration" };
      const audit = await auditAction(
        actor,
        actor.role === "admin" ? "realtor.created" : "realtor.registered",
        "realtor",
        record["REALTOR ID NO"]
      );
      return res.status(result.status).json({ ...result.body, ...audit });
    }
    return res.status(result.status).json(result.body);
  } catch (error) {
    console.error("Unable to create a Realtor record.", error);
    return res.status(error.status || 500).json({ error: error.status ? error.message : "Unable to save this Realtor record." });
  }
});

router.post("/realtors/import", requireRole("admin"), async (req, res) => {
  const csvText = String(req.body?.csv || "");

  if (!csvText.trim()) {
    return res.status(400).json({ error: "CSV content is required" });
  }

  try {
    const rows = await importCsvRecords(csvText);
    const audit = await auditAction(req.user, "realtor.imported", "realtor_batch", null, { recordCount: rows.length });
    return res.json({ rows, ...audit });
  } catch (error) {
    return res.status(400).json({ error: error.message || "Unable to import CSV" });
  }
});

router.post("/realtors/extract-image", async (req, res) => {
  if (isImageExtractionRateLimited(req)) {
    return res.status(429).json({ error: "Too many image requests. Try again in a minute." });
  }

  try {
    const values = await extractRealtorImage(req.body?.imageData);
    return res.json({ values });
  } catch (error) {
    return res.status(error.status || 500).json({ error: error.message || "Unable to extract this image" });
  }
});

router.post("/realtors/screen-registration-form", requireRole("admin"), async (req, res) => {
  if (isFormScreeningRateLimited(req)) {
    return res.status(429).json({ error: "Too many form screening requests. Try again in a minute." });
  }

  try {
    const { values, uncertainFields } = await extractRegistrationForm(
      req.body?.frontImageData,
      req.body?.backImageData,
      req.body?.frontText,
      req.body?.backText
    );
    return res.json({ values, uncertainFields });
  } catch (error) {
    return res.status(error.status || 500).json({ error: error.message || "Unable to screen this registration form." });
  }
});

router.post("/realtors/screen-registration-form/save", requireRole("admin"), async (req, res) => {
  const { record } = req.body || {};
  try {
    const result = await createRealtorRecord(record);
    if (result.status === 201) {
      const audit = await auditAction(req.user, "realtor.registered_from_form", "realtor", result.body.record["REALTOR ID NO"]);
      return res.status(result.status).json({ ...result.body, ...audit });
    }
    return res.status(result.status).json(result.body);
  } catch (error) {
    console.error("Unable to save a screened Realtor record.", error);
    return res.status(error.status || 500).json({ error: error.status ? error.message : "Unable to save the screened Realtor record." });
  }
});

router.post("/ai/chat", requireRole("admin"), async (req, res) => {
  const { prompt, rows } = req.body || {};

  if (!prompt || !String(prompt).trim()) {
    return res.status(400).json({ error: "A prompt is required." });
  }

  try {
    const records = Array.isArray(rows) && rows.length ? rows : await readRecords();
    const answer = await askAiAssistant(records, String(prompt).trim());
    return res.json({ answer });
  } catch (error) {
    return res.status(error.status || 500).json({ error: error.message || "Unable to generate an AI response." });
  }
});

router.put("/realtors/:id", requireRole("admin"), async (req, res) => {
  try {
    const index = Number(req.params.id);
    const record = req.body || {};
    const records = await readRecords();

    if (!Number.isInteger(index) || index < 0 || index >= records.length) {
      return res.status(404).json({ error: "Realtor not found" });
    }

    const updatedRecord = { ...records[index], ...record };
    try {
      validateRealtorProfilePhoto(updatedRecord);
    } catch (error) {
      return res.status(error.status || 400).json({ error: error.message });
    }
    records[index] = updatedRecord;
    const saved = await writeRecords(records);
    if (!saved) return res.status(500).json({ error: "The Realtor record could not be saved." });
    const audit = await auditAction(req.user, "realtor.updated", "realtor", updatedRecord["REALTOR ID NO"]);
    return res.json({ record: records[index], ...audit });
  } catch (error) {
    console.error("Unable to update a Realtor record.", error);
    return res.status(error.status || 500).json({ error: error.status ? error.message : "Unable to update this Realtor record." });
  }
});

router.delete("/realtors/:id", requireRole("admin"), async (req, res) => {
  try {
    const index = Number(req.params.id);
    const records = await readRecords();

    if (!Number.isInteger(index) || index < 0 || index >= records.length) {
      return res.status(404).json({ error: "Realtor not found" });
    }

    const deletedRealtorId = records[index]["REALTOR ID NO"];
    records.splice(index, 1);
    const saved = await writeRecords(records);
    if (!saved) return res.status(500).json({ error: "The Realtor record could not be deleted." });
    const audit = await auditAction(req.user, "realtor.deleted", "realtor", deletedRealtorId);
    return res.json({ success: true, ...audit });
  } catch (error) {
    console.error("Unable to delete a Realtor record.", error);
    return res.status(error.status || 500).json({ error: error.status ? error.message : "Unable to delete this Realtor record." });
  }
});

router.get("/dashboard", async (req, res) => {
  try {
    const { role } = req.query;

    if (!role) {
      return res.status(400).json({ error: "role is required" });
    }

    const user = readSession(req);
    if (!user) return res.status(401).json({ error: "Sign in to load your dashboard." });
    if (user.role !== role) return res.status(403).json({ error: "This account cannot access that dashboard." });

    const records = await readRecords();

    if (role === "admin") {
      return res.json({ rows: records });
    }

    if (role === "referrer") {
      return res.json({ rows: getReferrerRows(records, user.phone) });
    }

    if (role === "realtor") {
      const filtered = records.filter((record) => {
        return normalizePhone(record["REALTOR PHONE NO"]) === normalizePhone(user.phone);
      });
      return res.json({ rows: filtered.map(maskRealtorSensitiveFields) });
    }

    return res.status(400).json({ error: "Unknown role" });
  } catch (error) {
    console.error("Unable to load a dashboard.", error);
    return res.status(error.status || 500).json({ error: error.status ? error.message : "Unable to load the dashboard." });
  }
});

module.exports = {
  router,
  resolveLoginUser,
  getReferrerRows,
  generateNextRealtorId,
  validateRealtorProfilePhoto,
  maskRealtorSensitiveFields,
  extractRealtorImage,
  askAiAssistant
};
