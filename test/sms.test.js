const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizePhone, requestLoginCode, verifyLoginCode } = require("../server/sms");

test("normalizes Nigerian local and international numbers", () => {
  assert.equal(normalizePhone("0803 123 4567"), "+2348031234567");
  assert.equal(normalizePhone("+234-803-123-4567"), "+2348031234567");
  assert.equal(normalizePhone(""), "");
});

test("sends a single-use SMS code through the configured Twilio adapter", async () => {
  const previousFetch = global.fetch;
  const previousEnvironment = {
    TWILIO_ACCOUNT_SID: process.env.TWILIO_ACCOUNT_SID,
    TWILIO_AUTH_TOKEN: process.env.TWILIO_AUTH_TOKEN,
    TWILIO_FROM_NUMBER: process.env.TWILIO_FROM_NUMBER
  };
  let sentCode;
  process.env.TWILIO_ACCOUNT_SID = "test-account";
  process.env.TWILIO_AUTH_TOKEN = "test-token";
  process.env.TWILIO_FROM_NUMBER = "+15005550006";
  global.fetch = async (url, options) => {
    const body = new URLSearchParams(options.body);
    sentCode = body.get("Body").match(/\b\d{6}\b/)[0];
    return { ok: true, status: 201 };
  };

  try {
    await requestLoginCode("08030000001", "realtor", "test-request-ip", true);
    assert.ok(sentCode);
    assert.equal(verifyLoginCode("+2348030000001", "realtor", "000000", "test-verify-ip"), false);
    assert.equal(verifyLoginCode("+2348030000001", "realtor", sentCode, "test-verify-ip"), true);
    assert.equal(verifyLoginCode("+2348030000001", "realtor", sentCode, "test-verify-ip"), false);
  } finally {
    global.fetch = previousFetch;
    for (const [key, value] of Object.entries(previousEnvironment)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("does not generate an eligible login code without Twilio configuration", async () => {
  const previousEnvironment = {
    TWILIO_ACCOUNT_SID: process.env.TWILIO_ACCOUNT_SID,
    TWILIO_AUTH_TOKEN: process.env.TWILIO_AUTH_TOKEN,
    TWILIO_FROM_NUMBER: process.env.TWILIO_FROM_NUMBER
  };
  delete process.env.TWILIO_ACCOUNT_SID;
  delete process.env.TWILIO_AUTH_TOKEN;
  delete process.env.TWILIO_FROM_NUMBER;

  try {
    await assert.rejects(
      requestLoginCode("+2348030000002", "referrer", "missing-twilio-ip", true),
      { status: 503 }
    );
  } finally {
    for (const [key, value] of Object.entries(previousEnvironment)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
