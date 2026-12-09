const fs = require("node:fs/promises");
const path = require("node:path");
const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");

process.env.GOOGLE_SHEET_ID = "";
process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL = "";
process.env.GOOGLE_PRIVATE_KEY = "";
process.env.DB_SERVER = "";
process.env.DB_NAME = "";
process.env.DB_USER = "";
process.env.DB_PASSWORD = "";
const testDirectory = path.join(__dirname, ".tmp-properties-tests");
const propertiesPath = path.join(testDirectory, "properties.json");
const realtorsPath = path.join(testDirectory, "realtors.csv");
process.env.PROPERTIES_FILE_PATH = propertiesPath;
process.env.REALTORS_CSV_PATH = realtorsPath;
process.env.ADMIN_NAME = "Marketplace Test Admin";
process.env.ADMIN_PASSWORD = "marketplace-test-password";
process.env.SESSION_SECRET = "marketplace-test-session-secret-with-at-least-32-characters";

const { records } = require("../server/data");
const { writeRecords } = require("../server/googleSheets");
const { createSessionToken } = require("../server/auth");
const {
  officialProperties,
  readProperties,
  updateProperties,
  filterProperties,
  createProperty,
  updatePropertyStatus,
  deleteProperty
} = require("../server/properties");
const { router } = require("../server/routes");

const credentials = {
  adminName: process.env.ADMIN_NAME,
  adminPassword: process.env.ADMIN_PASSWORD
};

function sampleProperty(overrides = {}) {
  return {
    title: "Sunny Lekki residential land",
    description: "A residential plot for sale.",
    propertyType: "land",
    listingType: "sale",
    price: 2500000,
    areaSqm: 110,
    address: "12 Example Road",
    city: "Lekki",
    state: "Lagos",
    imageUrls: ["https://images.example.com/home.jpg"],
    ...overrides
  };
}

test.before(async () => {
  await fs.mkdir(testDirectory, { recursive: true });
  await fs.rm(propertiesPath, { force: true });
  await writeRecords(records);
});

test.after(async () => {
  if (global.marketplaceTestServer) {
    await new Promise((resolve, reject) => {
      global.marketplaceTestServer.close((error) => error ? reject(error) : resolve());
    });
  }
  await fs.rm(testDirectory, { recursive: true, force: true });
  delete process.env.PROPERTIES_FILE_PATH;
  delete process.env.REALTORS_CSV_PATH;
  delete process.env.ADMIN_NAME;
  delete process.env.ADMIN_PASSWORD;
  delete process.env.SESSION_SECRET;
});

test("starts with verified official estate listings and returns only approved land for sale", async () => {
  const properties = await readProperties();
  assert.equal(properties.length, officialProperties.length);
  assert.ok(properties.every((property) => property.isOfficial && !property.isDemo));
  assert.ok(properties.every((property) => property.propertyType === "land" && property.listingType === "sale"));
  assert.deepEqual(properties.map((property) => property.title), officialProperties.map((property) => property.title));
  assert.deepEqual(properties.map((property) => property.price), [3250000, 15000000, 3550000, 6550000, 6250000, 13500000, 3050000]);
  assert.ok(properties.every((property) => property.sourceUrl.startsWith("https://crystalgardenestate.com/property/")));
  assert.ok(properties.every((property) => property.imageUrls.length > 0 && property.imageUrls.every((url) => url.startsWith("/assets/estate/"))));
  for (const property of properties) {
    for (const imageUrl of property.imageUrls) {
      await fs.access(path.join(__dirname, "..", "public", imageUrl.slice(1)));
    }
  }
  assert.equal(properties.find((property) => property.title === "Smart City").areaDisplay, "50 × 100 ft");
  assert.equal(filterProperties([
    ...properties,
    { ...sampleProperty({ propertyType: "house" }), id: "old-home", status: "approved", isDemo: false },
    { ...sampleProperty({ listingType: "rent" }), id: "old-rental", status: "approved", isDemo: false },
    { ...sampleProperty(), id: "pending", status: "pending", isDemo: false }
  ]).length, officialProperties.length);
  assert.equal(filterProperties(properties, { city: "Anambra", propertyType: "land", listingType: "sale" }).length, 4);
  assert.throws(() => filterProperties(properties, { maxPrice: "not-a-price" }), /valid non-negative amount/);
  assert.throws(() => filterProperties(properties, { propertyType: "house" }), /Only land listings are available/);
  assert.throws(() => filterProperties(properties, { listingType: "rent" }), /Only land for sale is available/);
});

test("replaces fictional seed data while preserving submitted realtor listings", async () => {
  const realtorListing = { ...sampleProperty(), id: "saved-realtor-listing", status: "pending", isDemo: false };
  await fs.writeFile(propertiesPath, JSON.stringify([
    { id: "demo-land-lekki", isDemo: true },
    realtorListing
  ]));
  const properties = await readProperties();
  assert.equal(properties.length, officialProperties.length + 1);
  assert.ok(!properties.some((property) => property.id === "demo-land-lekki"));
  assert.ok(properties.some((property) => property.id === realtorListing.id));
  await fs.rm(propertiesPath, { force: true });
});

test("falls back safely when property data is invalid", async () => {
  await fs.writeFile(propertiesPath, "{ invalid json", "utf8");
  const properties = await readProperties();
  assert.deepEqual(properties.map((property) => property.id), officialProperties.map((property) => property.id));
  await fs.writeFile(propertiesPath, JSON.stringify({ properties: [] }), "utf8");
  const propertiesFromObject = await readProperties();
  assert.deepEqual(propertiesFromObject.map((property) => property.id), officialProperties.map((property) => property.id));
  await fs.rm(propertiesPath, { force: true });
});

test("does not persist seeded official listings in the property data file", async () => {
  await fs.rm(propertiesPath, { force: true });
  await updateProperties((properties) => {
    properties.push({ ...sampleProperty(), id: "submitted-land", status: "pending", isDemo: false });
    return properties;
  });
  const saved = JSON.parse(await fs.readFile(propertiesPath, "utf8"));
  assert.equal(saved.length, 1);
  assert.equal(saved[0].id, "submitted-land");
  assert.ok(saved.every((property) => !property.isOfficial));
  await fs.rm(propertiesPath, { force: true });
});

test("validates property fields and accepts only HTTPS photo URLs", () => {
  assert.throws(() => createProperty(sampleProperty({ price: -1 }), { name: "Agent" }, "pending"), /Price must be greater/);
  assert.throws(() => createProperty(sampleProperty({ imageUrls: ["http://images.example.com/home.jpg"] }), { name: "Agent" }, "pending"), /HTTPS/);
  assert.throws(() => createProperty(sampleProperty({ propertyType: "house" }), { name: "Agent" }, "pending"), /Only land listings/);
  assert.throws(() => createProperty(sampleProperty({ listingType: "rent" }), { name: "Agent" }, "pending"), /Only land listings for sale/);
  assert.throws(() => createProperty(sampleProperty({ areaSqm: 0 }), { name: "Agent", phone: "08000000000" }, "pending"), /Land area/);
  assert.throws(() => createProperty(sampleProperty(), { name: "Agent" }, "pending"), /Agent phone is required/);
});

test("serializes updates and persists listings to disk", async () => {
  const results = await Promise.all([
    updateProperties((properties) => {
      properties.push({ ...sampleProperty(), id: "first", status: "pending" });
      return properties.length;
    }),
    updateProperties((properties) => {
      properties.push({ ...sampleProperty(), id: "second", status: "pending" });
      return properties.length;
    })
  ]);
  assert.deepEqual(results, [officialProperties.length + 1, officialProperties.length + 2]);
  const saved = await readProperties();
  assert.ok(saved.some((property) => property.id === "first"));
  assert.ok(saved.some((property) => property.id === "second"));
});

test("registered agents submit pending listings and admins approve or delete them", async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", router);
  const server = app.listen(0, "127.0.0.1");
  global.marketplaceTestServer = server;
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}/api`;

  const denied = await fetch(`${baseUrl}/properties/admin/list`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(credentials)
  });
  assert.equal(denied.status, 401);

  const loginResponse = await fetch(`${baseUrl}/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ role: "admin", ...credentials })
  });
  assert.equal(loginResponse.status, 200);
  const setCookie = loginResponse.headers.get("set-cookie");
  assert.match(setCookie, /HttpOnly/i);
  const sessionCookie = setCookie.split(";")[0];
  const adminHeaders = { "Content-Type": "application/json", Cookie: sessionCookie };
  const realtorSession = createSessionToken({
    role: "realtor",
    name: records[0]["REALTORS NAME"],
    phone: records[0]["REALTOR PHONE NO"],
    email: records[0]["REALTOR EMAIL ADDRESS"]
  });
  const realtorHeaders = { "Content-Type": "application/json", Cookie: `realtor_session=${encodeURIComponent(realtorSession)}` };

  const adminDashboardWithoutSession = await fetch(`${baseUrl}/dashboard?role=admin`);
  assert.equal(adminDashboardWithoutSession.status, 401);
  const adminDashboardWithSession = await fetch(`${baseUrl}/dashboard?role=admin`, {
    headers: { Cookie: sessionCookie }
  });
  assert.equal(adminDashboardWithSession.status, 200);
  const realtorDashboard = await fetch(`${baseUrl}/dashboard?role=realtor&phone=someone-else@example.com`, {
    headers: realtorHeaders
  });
  assert.equal(realtorDashboard.status, 200);
  const realtorRows = (await realtorDashboard.json()).rows;
  assert.equal(realtorRows.length, 1);
  assert.equal(realtorRows[0]["BANK A/C NO"].slice(-4), String(records[0]["BANK A/C NO"]).slice(-4));
  assert.ok(realtorRows[0]["BANK A/C NO"].startsWith("*"));
  const deniedLeadList = await fetch(`${baseUrl}/admin/leads`);
  assert.equal(deniedLeadList.status, 401);

  const unregistered = await fetch(`${baseUrl}/properties/submissions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: `realtor_session=${encodeURIComponent(createSessionToken({ role: "realtor", phone: "00000000000" }))}`
    },
    body: JSON.stringify({ realtorPhone: "00000000000", property: sampleProperty() })
  });
  assert.equal(unregistered.status, 403);

  const missingPropertySession = await fetch(`${baseUrl}/properties/submissions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ property: sampleProperty() })
  });
  assert.equal(missingPropertySession.status, 401);

  const houseSubmission = await fetch(`${baseUrl}/properties/submissions`, {
    method: "POST",
    headers: realtorHeaders,
    body: JSON.stringify({
      realtorPhone: records[0]["REALTOR PHONE NO"],
      property: sampleProperty({ propertyType: "house" })
    })
  });
  assert.equal(houseSubmission.status, 400);
  assert.match((await houseSubmission.json()).error, /Only land listings/);

  const rentalSubmission = await fetch(`${baseUrl}/properties/submissions`, {
    method: "POST",
    headers: realtorHeaders,
    body: JSON.stringify({
      realtorPhone: records[0]["REALTOR PHONE NO"],
      property: sampleProperty({ listingType: "rent" })
    })
  });
  assert.equal(rentalSubmission.status, 400);
  assert.match((await rentalSubmission.json()).error, /Only land listings for sale/);

  const submittedResponse = await fetch(`${baseUrl}/properties/submissions`, {
    method: "POST",
    headers: realtorHeaders,
    body: JSON.stringify({
      realtorPhone: records[0]["REALTOR PHONE NO"],
      property: sampleProperty({ agentName: "Cannot impersonate an agent" })
    })
  });
  assert.equal(submittedResponse.status, 201);
  const submitted = await submittedResponse.json();
  assert.equal(submitted.property.agentName, records[0]["REALTORS NAME"]);
  assert.equal(submitted.property.status, "pending");

  const publicResponse = await fetch(`${baseUrl}/properties`);
  const publicProperties = (await publicResponse.json()).properties;
  assert.ok(!publicProperties.some((property) => property.id === submitted.property.id));

  const reviewResponse = await fetch(`${baseUrl}/properties/admin/${submitted.property.id}/review`, {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({ status: "approved" })
  });
  assert.equal(reviewResponse.status, 200);
  const approvedResponse = await fetch(`${baseUrl}/properties?search=Sunny+Lekki`);
  const approvedProperties = (await approvedResponse.json()).properties;
  assert.equal(approvedProperties.length, 1);
  assert.equal(approvedProperties[0].id, submitted.property.id);

  const removed = await fetch(`${baseUrl}/properties/admin/${submitted.property.id}/delete`, {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({})
  });
  assert.equal(removed.status, 200);

  const directResponse = await fetch(`${baseUrl}/properties/admin`, {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({
      property: sampleProperty({ title: "Admin published land" }),
      agentName: "Jane Agent",
      agentPhone: "08000000000",
      agentEmail: "agent@example.com"
    })
  });
  assert.equal(directResponse.status, 201);
  const direct = await directResponse.json();
  assert.equal(direct.property.status, "approved");
  assert.equal(direct.property.isDemo, false);
});

test("official listings cannot be changed or deleted from the realtor admin page", () => {
  const properties = structuredClone(officialProperties);
  assert.throws(() => updatePropertyStatus(properties, properties[0].id, "rejected"), /Seeded listings/);
  assert.throws(() => deleteProperty(properties, properties[0].id), /Seeded listings/);
});

test("older home and rental listings stay hidden and cannot be approved", () => {
  const olderHouse = {
    ...sampleProperty({ propertyType: "house" }),
    id: "older-house",
    status: "pending",
    isDemo: false
  };
  const olderRental = {
    ...sampleProperty({ listingType: "rent" }),
    id: "older-rental",
    status: "approved",
    isDemo: false
  };
  assert.deepEqual(filterProperties([olderHouse, olderRental]), []);
  assert.throws(() => updatePropertyStatus([olderHouse], olderHouse.id, "approved"), /Only land listings for sale/);
});
