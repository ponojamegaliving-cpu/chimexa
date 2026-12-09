const { sql, connectDB, isDatabaseConfigured } = require("./db");

const LEAD_STATUSES = new Set(["new", "contacted", "qualified", "converted", "lost"]);
const LEDGER_TYPES = new Set(["registration", "commission", "refund", "adjustment"]);
const LEDGER_STATUSES = new Set(["pending", "paid", "void"]);

function createValidationError(message) {
  const error = new Error(message);
  error.status = 400;
  return error;
}

function requireDatabase() {
  if (!isDatabaseConfigured()) {
    const error = new Error("This feature requires the configured SQL Server database.");
    error.status = 503;
    throw error;
  }
}

function cleanText(value, label, maximumLength, required = false) {
  const text = String(value ?? "").trim();
  if (required && !text) throw createValidationError(`${label} is required.`);
  if (text.length > maximumLength) throw createValidationError(`${label} must be ${maximumLength} characters or fewer.`);
  return text;
}

function optionalDate(value, label) {
  if (value === undefined || value === null || value === "") return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw createValidationError(`${label} must be a valid date.`);
  return date;
}

function validUuid(value, label) {
  const id = String(value || "").trim();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
    throw createValidationError(`${label} must be a valid ID.`);
  }
  return id;
}

async function writeAuditLog(actor, actionName, entityType, entityId, details = {}) {
  requireDatabase();
  const pool = await connectDB();
  await pool.request()
    .input("actorName", sql.NVarChar(160), cleanText(actor?.name || "System", "Actor name", 160, true))
    .input("actorRole", sql.NVarChar(40), cleanText(actor?.role || "system", "Actor role", 40, true))
    .input("actionName", sql.NVarChar(100), cleanText(actionName, "Action", 100, true))
    .input("entityType", sql.NVarChar(80), cleanText(entityType, "Entity type", 80, true))
    .input("entityId", sql.NVarChar(160), entityId ? String(entityId) : null)
    .input("detailsJson", sql.NVarChar(sql.MAX), JSON.stringify(details))
    .query(`
      INSERT INTO dbo.AuditLogs (ActorName, ActorRole, ActionName, EntityType, EntityId, DetailsJson)
      VALUES (@actorName, @actorRole, @actionName, @entityType, @entityId, @detailsJson)
    `);
}

async function auditWarningOnFailure(actor, actionName, entityType, entityId, details) {
    try {
      await writeAuditLog(actor, actionName, entityType, entityId, details);
      return "";
    } catch (error) {
      console.error("Audit log write failed after a completed operation.", error);
      return "The change was saved, but its audit event could not be recorded.";
    }
}

async function listAuditLogs(limit = 100) {
  requireDatabase();
  const parsedLimit = Number(limit);
  if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 500) {
    throw createValidationError("Limit must be an integer between 1 and 500.");
  }
  const pool = await connectDB();
  const result = await pool.request()
    .input("limit", sql.Int, parsedLimit)
    .query(`
      SELECT TOP (@limit) Id, ActorName, ActorRole, ActionName, EntityType, EntityId, CreatedAt
      FROM dbo.AuditLogs
      ORDER BY CreatedAt DESC, Id DESC
    `);
  return result.recordset;
}

async function listLeads(limit = 200) {
  requireDatabase();
  const parsedLimit = Number(limit);
  if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 500) {
    throw createValidationError("Limit must be an integer between 1 and 500.");
  }
  const pool = await connectDB();
  const result = await pool.request()
    .input("limit", sql.Int, parsedLimit)
    .query(`
    SELECT TOP (@limit) Id, ClientName, Phone, Email, Source, Status, AssignedRealtorId, FollowUpAt, Notes, CreatedBy, CreatedAt, UpdatedAt
    FROM dbo.Leads
    ORDER BY COALESCE(FollowUpAt, CreatedAt), CreatedAt DESC
  `);
  return result.recordset;
}

async function createLead(input, actor) {
  requireDatabase();
  const lead = {
    clientName: cleanText(input?.clientName, "Client name", 160, true),
    phone: cleanText(input?.phone, "Phone", 40, true),
    email: cleanText(input?.email, "Email", 200),
    source: cleanText(input?.source, "Source", 80),
    status: cleanText(input?.status || "new", "Status", 30, true).toLowerCase(),
    assignedRealtorId: cleanText(input?.assignedRealtorId, "Assigned Realtor ID", 100),
    followUpAt: optionalDate(input?.followUpAt, "Follow-up date"),
    notes: cleanText(input?.notes, "Notes", 2000)
  };
  if (!LEAD_STATUSES.has(lead.status)) throw createValidationError("Choose a valid lead status.");

  const pool = await connectDB();
  const result = await pool.request()
    .input("clientName", sql.NVarChar(160), lead.clientName)
    .input("phone", sql.NVarChar(40), lead.phone)
    .input("email", sql.NVarChar(200), lead.email || null)
    .input("source", sql.NVarChar(80), lead.source || null)
    .input("status", sql.NVarChar(30), lead.status)
    .input("assignedRealtorId", sql.NVarChar(100), lead.assignedRealtorId || null)
    .input("followUpAt", sql.DateTime2, lead.followUpAt)
    .input("notes", sql.NVarChar(2000), lead.notes || null)
    .input("createdBy", sql.NVarChar(160), actor.name)
    .query(`
      INSERT INTO dbo.Leads (ClientName, Phone, Email, Source, Status, AssignedRealtorId, FollowUpAt, Notes, CreatedBy)
      OUTPUT INSERTED.*
      VALUES (@clientName, @phone, @email, @source, @status, @assignedRealtorId, @followUpAt, @notes, @createdBy)
    `);
  const created = result.recordset[0];
  created.auditWarning = await auditWarningOnFailure(actor, "lead.created", "lead", created.Id, { status: created.Status });
  return created;
}

async function updateLead(id, input, actor) {
  requireDatabase();
  const leadId = validUuid(id, "Lead ID");
  const allowedFields = [];
  const request = (await connectDB()).request().input("id", sql.UniqueIdentifier, leadId);

  if (Object.prototype.hasOwnProperty.call(input || {}, "status")) {
    const status = cleanText(input.status, "Status", 30, true).toLowerCase();
    if (!LEAD_STATUSES.has(status)) throw createValidationError("Choose a valid lead status.");
    request.input("status", sql.NVarChar(30), status);
    allowedFields.push("[Status] = @status");
  }
  if (Object.prototype.hasOwnProperty.call(input || {}, "assignedRealtorId")) {
    const assignedRealtorId = cleanText(input.assignedRealtorId, "Assigned Realtor ID", 100);
    request.input("assignedRealtorId", sql.NVarChar(100), assignedRealtorId || null);
    allowedFields.push("[AssignedRealtorId] = @assignedRealtorId");
  }
  if (Object.prototype.hasOwnProperty.call(input || {}, "followUpAt")) {
    request.input("followUpAt", sql.DateTime2, optionalDate(input.followUpAt, "Follow-up date"));
    allowedFields.push("[FollowUpAt] = @followUpAt");
  }
  if (Object.prototype.hasOwnProperty.call(input || {}, "notes")) {
    const notes = cleanText(input.notes, "Notes", 2000);
    request.input("notes", sql.NVarChar(2000), notes || null);
    allowedFields.push("[Notes] = @notes");
  }
  if (!allowedFields.length) throw createValidationError("Provide at least one lead field to update.");

  const result = await request.query(`
    UPDATE dbo.Leads
    SET ${allowedFields.join(", ")}, [UpdatedAt] = SYSUTCDATETIME()
    OUTPUT INSERTED.*
    WHERE [Id] = @id
  `);
  const updated = result.recordset[0];
  if (updated) {
    updated.auditWarning = await auditWarningOnFailure(actor, "lead.updated", "lead", updated.Id, { status: updated.Status });
  }
  return updated || null;
}

async function listLedgerEntries(realtorId, limit = 200) {
  requireDatabase();
  const parsedLimit = Number(limit);
  if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 500) {
    throw createValidationError("Limit must be an integer between 1 and 500.");
  }
  const pool = await connectDB();
  const request = pool.request().input("limit", sql.Int, parsedLimit);
  const where = [];
  if (realtorId) {
    request.input("realtorId", sql.NVarChar(100), cleanText(realtorId, "Realtor ID", 100, true));
    where.push("[RealtorId] = @realtorId");
  }
  const result = await request.query(`
    SELECT TOP (@limit) Id, RealtorId, EntryType, Amount, Currency, Status, Reference, OccurredAt, Notes, CreatedBy, CreatedAt
    FROM dbo.PaymentLedger
    ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
    ORDER BY CreatedAt DESC
  `);
  return result.recordset;
}

async function createLedgerEntry(input, actor) {
  requireDatabase();
  const entry = {
    realtorId: cleanText(input?.realtorId, "Realtor ID", 100, true),
    entryType: cleanText(input?.entryType, "Entry type", 30, true).toLowerCase(),
    amount: Number(input?.amount),
    currency: cleanText(input?.currency || "NGN", "Currency", 3, true).toUpperCase(),
    status: cleanText(input?.status || "pending", "Status", 20, true).toLowerCase(),
    reference: cleanText(input?.reference, "Reference", 120),
    occurredAt: optionalDate(input?.occurredAt, "Payment date"),
    notes: cleanText(input?.notes, "Notes", 1000)
  };
  if (!LEDGER_TYPES.has(entry.entryType)) throw createValidationError("Choose a valid ledger entry type.");
  if (!Number.isFinite(entry.amount) || entry.amount <= 0 || entry.amount > 1_000_000_000_000) {
    throw createValidationError("Amount must be greater than zero and within the supported range.");
  }
  if (!/^[A-Z]{3}$/.test(entry.currency)) throw createValidationError("Currency must be a three-letter code.");
  if (!LEDGER_STATUSES.has(entry.status)) throw createValidationError("Choose a valid ledger status.");

  const pool = await connectDB();
  const result = await pool.request()
    .input("realtorId", sql.NVarChar(100), entry.realtorId)
    .input("entryType", sql.NVarChar(30), entry.entryType)
    .input("amount", sql.Decimal(19, 2), entry.amount)
    .input("currency", sql.Char(3), entry.currency)
    .input("status", sql.NVarChar(20), entry.status)
    .input("reference", sql.NVarChar(120), entry.reference || null)
    .input("occurredAt", sql.DateTime2, entry.occurredAt)
    .input("notes", sql.NVarChar(1000), entry.notes || null)
    .input("createdBy", sql.NVarChar(160), actor.name)
    .query(`
      INSERT INTO dbo.PaymentLedger (RealtorId, EntryType, Amount, Currency, Status, Reference, OccurredAt, Notes, CreatedBy)
      OUTPUT INSERTED.*
      VALUES (@realtorId, @entryType, @amount, @currency, @status, @reference, @occurredAt, @notes, @createdBy)
    `);
  const created = result.recordset[0];
  created.auditWarning = await auditWarningOnFailure(actor, "ledger.created", "payment_ledger", created.Id, {
    realtorId: created.RealtorId,
    entryType: created.EntryType,
    amount: created.Amount,
    currency: created.Currency,
    status: created.Status
  });
  return created;
}

async function updateLedgerStatus(id, status, actor) {
  requireDatabase();
  const entryId = validUuid(id, "Ledger entry ID");
  const nextStatus = cleanText(status, "Status", 20, true).toLowerCase();
  if (!LEDGER_STATUSES.has(nextStatus)) throw createValidationError("Choose a valid ledger status.");
  const pool = await connectDB();
  const transaction = new sql.Transaction(pool);
  await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  let updated;
  try {
    const currentResult = await new sql.Request(transaction)
      .input("id", sql.UniqueIdentifier, entryId)
      .query("SELECT * FROM dbo.PaymentLedger WITH (UPDLOCK, HOLDLOCK) WHERE [Id] = @id");
    const current = currentResult.recordset[0];
    if (!current) {
      await transaction.commit();
      return null;
    }
    if (current.Status !== "pending" && current.Status !== nextStatus) {
      const error = new Error("Paid and void ledger entries are final. Add an adjustment entry instead.");
      error.status = 409;
      throw error;
    }
    if (current.Status === nextStatus) {
      await transaction.commit();
      return current;
    }
    const result = await new sql.Request(transaction)
      .input("id", sql.UniqueIdentifier, entryId)
      .input("status", sql.NVarChar(20), nextStatus)
      .query(`
        UPDATE dbo.PaymentLedger
        SET [Status] = @status
        OUTPUT INSERTED.*
        WHERE [Id] = @id
      `);
    updated = result.recordset[0];
    await transaction.commit();
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
  if (updated) {
    updated.auditWarning = await auditWarningOnFailure(actor, "ledger.status_updated", "payment_ledger", updated.Id, {
      status: updated.Status,
      realtorId: updated.RealtorId
    });
  }
  return updated || null;
}

module.exports = {
  writeAuditLog,
  listAuditLogs,
  listLeads,
  createLead,
  updateLead,
  listLedgerEntries,
  createLedgerEntry,
  updateLedgerStatus
};
