const { createHmac, randomBytes, timingSafeEqual } = require("node:crypto");

const SESSION_COOKIE = "realtor_session";
const SESSION_LIFETIME_SECONDS = 8 * 60 * 60;
const configuredSecret = process.env.SESSION_SECRET || "";
const SESSION_SECRET = process.env.NODE_ENV === "production"
  ? (configuredSecret.length >= 32 ? configuredSecret : "")
  : configuredSecret || randomBytes(32).toString("hex");

function isSessionSecretConfigured() {
  return Boolean(SESSION_SECRET);
}

function sign(value) {
  if (!SESSION_SECRET) {
    const error = new Error("SESSION_SECRET must be configured before sessions can be issued.");
    error.status = 503;
    throw error;
  }
  return createHmac("sha256", SESSION_SECRET).update(value).digest("base64url");
}

function createSessionToken(user) {
  const now = Math.floor(Date.now() / 1000);
  const payload = Buffer.from(JSON.stringify({
    user,
    issuedAt: now,
    expiresAt: now + SESSION_LIFETIME_SECONDS,
    nonce: randomBytes(16).toString("hex")
  })).toString("base64url");
  return `${payload}.${sign(payload)}`;
}

function readCookie(request, name) {
  const cookieHeader = request.headers.cookie || "";
  const prefix = `${name}=`;
  const cookie = cookieHeader.split(";").map((part) => part.trim()).find((part) => part.startsWith(prefix));
  if (!cookie) return "";
  try {
    return decodeURIComponent(cookie.slice(prefix.length));
  } catch {
    return "";
  }
}

function readSession(request) {
  const token = readCookie(request, SESSION_COOKIE);
  if (!SESSION_SECRET) return null;
  const [payload, signature, extra] = token.split(".");
  if (!payload || !signature || extra) return null;

  const expected = sign(payload);
  const actualBuffer = Buffer.from(signature);
  const expectedBuffer = Buffer.from(expected);
  if (actualBuffer.length !== expectedBuffer.length || !timingSafeEqual(actualBuffer, expectedBuffer)) return null;

  try {
    const session = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (!session.user || !session.expiresAt || session.expiresAt <= Math.floor(Date.now() / 1000)) return null;
    return session.user;
  } catch {
    return null;
  }
}

function setSessionCookie(response, user) {
  const token = createSessionToken(user);
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  response.setHeader(
    "Set-Cookie",
    `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_LIFETIME_SECONDS}${secure}`
  );
}

function clearSessionCookie(response) {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  response.setHeader("Set-Cookie", `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure}`);
}

function requireRole(...roles) {
  return (request, response, next) => {
    const user = readSession(request);
    if (!user || !roles.includes(user.role)) {
      return response.status(401).json({ error: "Sign in with an authorized account to continue." });
    }
    request.user = user;
    return next();
  };
}

module.exports = {
  SESSION_COOKIE,
  isSessionSecretConfigured,
  createSessionToken,
  readSession,
  setSessionCookie,
  clearSessionCookie,
  requireRole
};
