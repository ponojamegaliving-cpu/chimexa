const operationsStatus = document.getElementById("operationsStatus");
const leadsList = document.getElementById("leadsList");
const ledgerList = document.getElementById("ledgerList");
const auditList = document.getElementById("auditList");
const leadForm = document.getElementById("leadForm");
const ledgerForm = document.getElementById("ledgerForm");
const operationsLogout = document.getElementById("operationsLogout");

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[character]);
}

function setOperationsStatus(message, isError = false) {
  operationsStatus.textContent = message;
  operationsStatus.style.color = isError ? "#a92b20" : "";
}

async function adminApi(path, options = {}) {
  const response = await fetch(`/api/admin/${path}`, {
    ...options,
    headers: { "Content-Type": "application/json", ...(options.headers || {}) }
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Admin operation failed.");
  return data;
}

function formatDate(value) {
  if (!value) return "Not set";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Not set" : date.toLocaleString();
}

function renderLeads(leads) {
  leadsList.innerHTML = leads.length ? leads.map((lead) => `
    <article class="admin-operation-item">
      <div>
        <h3>${escapeHtml(lead.ClientName)}</h3>
        <p>${escapeHtml(lead.Phone)} ${lead.Email ? `· ${escapeHtml(lead.Email)}` : ""}</p>
        <p>Status: <strong>${escapeHtml(lead.Status)}</strong> · Follow-up: ${escapeHtml(formatDate(lead.FollowUpAt))}</p>
        <p>Assigned Realtor: ${escapeHtml(lead.AssignedRealtorId || "Unassigned")}</p>
        ${lead.Notes ? `<p>${escapeHtml(lead.Notes)}</p>` : ""}
      </div>
      <label>Update status
        <select data-lead-status="${escapeHtml(lead.Id)}">
          ${["new", "contacted", "qualified", "converted", "lost"].map((status) =>
            `<option value="${status}" ${status === lead.Status ? "selected" : ""}>${status}</option>`
          ).join("")}
        </select>
      </label>
    </article>
  `).join("") : "<p>No leads recorded yet.</p>";
}

function renderLedger(entries) {
  ledgerList.innerHTML = entries.length ? entries.map((entry) => `
    <article class="admin-operation-item">
      <div>
        <h3>${escapeHtml(entry.EntryType)} · ${escapeHtml(entry.RealtorId)}</h3>
        <p>${escapeHtml(entry.Currency)} ${Number(entry.Amount).toLocaleString()} · Status: <strong>${escapeHtml(entry.Status)}</strong></p>
        <p>Reference: ${escapeHtml(entry.Reference || "Not set")} · Date: ${escapeHtml(formatDate(entry.OccurredAt))}</p>
        ${entry.Notes ? `<p>${escapeHtml(entry.Notes)}</p>` : ""}
      </div>
      <label>Update status
        <select data-ledger-status="${escapeHtml(entry.Id)}">
          ${["pending", "paid", "void"].map((status) =>
            `<option value="${status}" ${status === entry.Status ? "selected" : ""}>${status}</option>`
          ).join("")}
        </select>
      </label>
    </article>
  `).join("") : "<p>No payment records recorded yet.</p>";
}

function renderAudit(logs) {
  auditList.innerHTML = logs.length ? logs.map((log) => `
    <article class="admin-operation-item">
      <div>
        <h3>${escapeHtml(log.ActionName)} · ${escapeHtml(log.EntityType)}</h3>
        <p>${escapeHtml(log.ActorName)} (${escapeHtml(log.ActorRole)}) · ${escapeHtml(log.EntityId || "No entity ID")}</p>
        <p>${escapeHtml(formatDate(log.CreatedAt))}</p>
      </div>
    </article>
  `).join("") : "<p>No audit events recorded yet.</p>";
}

async function loadOperations() {
  const [leads, ledger, audit] = await Promise.all([
    adminApi("leads?limit=200"),
    adminApi("ledger?limit=200"),
    adminApi("audit?limit=100")
  ]);
  renderLeads(leads.leads || []);
  renderLedger(ledger.entries || []);
  renderAudit(audit.logs || []);
}

leadForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    const form = Object.fromEntries(new FormData(leadForm).entries());
    const result = await adminApi("leads", { method: "POST", body: JSON.stringify(form) });
    leadForm.reset();
    await loadOperations();
    setOperationsStatus(`Added lead for ${result.lead.ClientName}.${result.notificationWarning ? ` ${result.notificationWarning}` : ""}${result.auditWarning ? ` ${result.auditWarning}` : ""}`);
  } catch (error) {
    setOperationsStatus(error.message || "Unable to add this lead.", true);
  }
});

ledgerForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    const form = Object.fromEntries(new FormData(ledgerForm).entries());
    const result = await adminApi("ledger", { method: "POST", body: JSON.stringify(form) });
    ledgerForm.reset();
    await loadOperations();
    setOperationsStatus(`Added ${result.entry.EntryType} ledger entry.${result.notificationWarning ? ` ${result.notificationWarning}` : ""}${result.auditWarning ? ` ${result.auditWarning}` : ""}`);
  } catch (error) {
    setOperationsStatus(error.message || "Unable to add this ledger entry.", true);
  }
});

document.addEventListener("change", async (event) => {
  const leadId = event.target.dataset.leadStatus;
  const ledgerId = event.target.dataset.ledgerStatus;
  try {
    if (leadId) {
      const result = await adminApi(`leads/${encodeURIComponent(leadId)}`, {
        method: "PATCH",
        body: JSON.stringify({ status: event.target.value })
      });
      setOperationsStatus(`Lead status updated.${result.notificationWarning ? ` ${result.notificationWarning}` : ""}${result.auditWarning ? ` ${result.auditWarning}` : ""}`);
    } else if (ledgerId) {
      const result = await adminApi(`ledger/${encodeURIComponent(ledgerId)}/status`, {
        method: "PATCH",
        body: JSON.stringify({ status: event.target.value })
      });
      setOperationsStatus(`Ledger status updated.${result.notificationWarning ? ` ${result.notificationWarning}` : ""}${result.auditWarning ? ` ${result.auditWarning}` : ""}`);
    } else {
      return;
    }
    await loadOperations();
  } catch (error) {
    setOperationsStatus(error.message || "Unable to update this record.", true);
    await loadOperations().catch((loadError) => setOperationsStatus(loadError.message, true));
  }
});

operationsLogout.addEventListener("click", async () => {
  try {
    const response = await fetch("/api/logout", { method: "POST" });
    if (!response.ok) throw new Error("Unable to sign out.");
    window.location.href = "/admin";
  } catch (error) {
    setOperationsStatus(error.message || "Unable to sign out.", true);
  }
});

loadOperations().catch((error) => {
  setOperationsStatus(error.message || "Unable to load admin operations. Sign in and verify SQL Server is configured.", true);
});
