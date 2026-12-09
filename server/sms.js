const { createHash, randomBytes, randomInt, timingSafeEqual } = require("node:crypto");

const challenges = new Map();
const requestLimits = new Map();
const addressLimits = new Map();
const verificationLimits = new Map();
const CODE_LIFETIME_MS = 5 * 60_000;

function normalizePhone(value) {
  const raw = String(value || "").trim();
  const digits = raw.replace(/[^\d]/g, "");
  if (!digits) return "";
  if (raw.startsWith("+")) return `+${digits}`;
  if (digits.startsWith("234")) return `+${digits}`;
  if (digits.startsWith("0")) return `+234${digits.slice(1)}`;
  return `+${digits}`;
}

function isTwilioConfigured() {
  return Boolean(
    process.env.TWILIO_ACCOUNT_SID &&
    process.env.TWILIO_AUTH_TOKEN &&
    process.env.TWILIO_FROM_NUMBER
  );
}

function isRateLimited(limits, key, maximum, windowMs) {
  const now = Date.now();
  for (const [entryKey, entry] of limits) {
    if (entry.expiresAt <= now) limits.delete(entryKey);
  }
  const current = limits.get(key);
  if (!current || current.expiresAt <= now) {
    limits.set(key, { count: 1, expiresAt: now + windowMs });
    return false;
  }
  if (current.count >= maximum) return true;
  current.count += 1;
  return false;
}

function hashCode(salt, code) {
  return createHash("sha256").update(`${salt}:${code}`).digest();
}

async function sendSms(to, message) {
  if (!isTwilioConfigured()) {
    const error = new Error("SMS sign-in is unavailable until Twilio is configured on the server.");
    error.status = 503;
    throw error;
  }

  const accountSid = process.env.TWILIO_ACCOUNT_SID;
  const auth = Buffer.from(`${accountSid}:${process.env.TWILIO_AUTH_TOKEN}`).toString("base64");
  const body = new URLSearchParams({
    To: to,
    From: process.env.TWILIO_FROM_NUMBER,
    Body: message
  });
  let response;
  try {
    response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Messages.json`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${auth}`,
        "Content-Type": "application/x-www-form-urlencoded"
      },
      body: body.toString(),
      signal: AbortSignal.timeout(15_000)
    });
  } catch (cause) {
    const error = new Error("Unable to reach the SMS provider. Try again shortly.");
    error.status = 503;
    error.cause = cause;
    throw error;
  }

  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    console.error("Twilio message delivery failed.", {
      status: response.status,
      providerCode: payload.code || null
    });
    const error = new Error("The verification message could not be sent. Check the phone number or contact support.");
    error.status = 502;
    throw error;
  }
}

async function requestLoginCode(phone, role, address, eligible) {
  for (const [key, challenge] of challenges) {
    if (challenge.expiresAt <= Date.now()) challenges.delete(key);
  }
  const normalizedPhone = normalizePhone(phone);
  if (!/^\+[1-9]\d{7,14}$/.test(normalizedPhone)) {
    const error = new Error("Enter a valid phone number, including the country code if needed.");
    error.status = 400;
    throw error;
  }

  if (isRateLimited(addressLimits, address || "unknown", 10, 60 * 60_000) ||
      isRateLimited(requestLimits, normalizedPhone, 3, 60 * 60_000)) {
    const error = new Error("Too many code requests. Try again in an hour.");
    error.status = 429;
    throw error;
  }

  if (eligible) {
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    const salt = randomBytes(16).toString("hex");
    challenges.set(`${role}:${normalizedPhone}`, {
      salt,
      hash: hashCode(salt, code),
      expiresAt: Date.now() + CODE_LIFETIME_MS,
      attempts: 0
    });
    await sendSms(normalizedPhone, `Your Crystal Garden sign-in code is ${code}. It expires in 5 minutes. Do not share it.`);
  }

  return { message: "If this number is eligible, a verification code has been sent." };
}

function verifyLoginCode(phone, role, code, address) {
  const normalizedPhone = normalizePhone(phone);
  if (isRateLimited(verificationLimits, address || "unknown", 15, 15 * 60_000)) return false;
  const key = `${role}:${normalizedPhone}`;
  const challenge = challenges.get(key);
  if (!challenge || challenge.expiresAt <= Date.now() || challenge.attempts >= 5) {
    challenges.delete(key);
    return false;
  }
  challenge.attempts += 1;

  if (!/^\d{6}$/.test(String(code || ""))) return false;
  const actual = hashCode(challenge.salt, String(code));
  if (actual.length !== challenge.hash.length || !timingSafeEqual(actual, challenge.hash)) return false;
  challenges.delete(key);
  return true;
}

module.exports = {
  normalizePhone,
  isTwilioConfigured,
  requestLoginCode,
  verifyLoginCode
};
