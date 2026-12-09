const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");

process.env.NODE_ENV = "production";
process.env.ADMIN_NAME = "Test Administrator";
process.env.ADMIN_PASSWORD = "test-admin-password-with-length";
process.env.ADMIN_PHONE = "+2348030000999";
process.env.SESSION_SECRET = "test-session-secret-that-is-at-least-thirty-two-characters";
process.env.TWILIO_ACCOUNT_SID = "test-account";
process.env.TWILIO_AUTH_TOKEN = "test-token";
process.env.TWILIO_FROM_NUMBER = "+15005550006";
process.env.GOOGLE_SHEET_ID = "";
process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL = "";
process.env.GOOGLE_PRIVATE_KEY = "";
process.env.DB_SERVER = "";
process.env.DB_NAME = "";
process.env.DB_USER = "";
process.env.DB_PASSWORD = "";

const { router } = require("../server/routes");

function requestJson(server, method, route, body, cookie) {
  return new Promise((resolve, reject) => {
    const request = http.request({
      host: "127.0.0.1",
      port: server.address().port,
      method,
      path: route,
      headers: {
        "Content-Type": "application/json",
        ...(cookie ? { Cookie: cookie } : {})
      }
    }, (response) => {
      let responseBody = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => { responseBody += chunk; });
      response.on("end", () => {
        resolve({
          status: response.statusCode,
          headers: response.headers,
          body: responseBody ? JSON.parse(responseBody) : {}
        });
      });
    });
    request.on("error", reject);
    if (body !== undefined) request.write(JSON.stringify(body));
    request.end();
  });
}

test("production admin login requires SMS MFA and issues an HttpOnly session", async () => {
  const previousFetch = global.fetch;
  let sentCode;
  global.fetch = async (url, options) => {
    assert.match(String(url), /api\.twilio\.com/);
    sentCode = new URLSearchParams(options.body).get("Body").match(/\b\d{6}\b/)[0];
    return { ok: true, status: 201 };
  };

  const app = express();
  app.use(express.json());
  app.use("/api", router);
  const server = app.listen(0, "127.0.0.1");

  try {
    await new Promise((resolve, reject) => {
      server.once("listening", resolve);
      server.once("error", reject);
    });

    const denied = await requestJson(server, "GET", "/api/admin/leads");
    assert.equal(denied.status, 401);

    const passwordStep = await requestJson(server, "POST", "/api/login", {
      role: "admin",
      adminName: process.env.ADMIN_NAME,
      adminPassword: process.env.ADMIN_PASSWORD
    });
    assert.equal(passwordStep.status, 200);
    assert.equal(passwordStep.body.requiresVerification, true);
    assert.ok(sentCode);

    const verification = await requestJson(server, "POST", "/api/login/verify-code", {
      role: "admin",
      code: sentCode
    });
    assert.equal(verification.status, 200);
    const setCookie = verification.headers["set-cookie"][0];
    assert.match(setCookie, /HttpOnly/i);
    const cookie = setCookie.split(";")[0];

    const authorized = await requestJson(server, "GET", "/api/admin/leads", undefined, cookie);
    assert.equal(authorized.status, 503);
    assert.match(authorized.body.error, /SQL Server/);

    const signedOut = await requestJson(server, "POST", "/api/logout", {});
    assert.match(signedOut.headers["set-cookie"][0], /Max-Age=0/);
  } finally {
    global.fetch = previousFetch;
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
});
