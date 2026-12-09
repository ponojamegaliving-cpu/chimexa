const adminLoginForm = document.getElementById("adminLoginForm");
const adminLoginStatus = document.getElementById("adminLoginStatus");
const adminLoginSubmit = document.getElementById("adminLoginSubmit");
const adminCodeForm = document.getElementById("adminCodeForm");
const adminVerificationCode = document.getElementById("adminVerificationCode");
const adminCodeSubmit = document.getElementById("adminCodeSubmit");

function finishAdminSignIn(user) {
  localStorage.setItem("realtorCurrentUser", JSON.stringify(user));
  window.location.href = "/realtors.html";
}

adminLoginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  adminLoginStatus.textContent = "";
  adminLoginStatus.className = "registration-status";
  adminLoginSubmit.disabled = true;
  adminLoginSubmit.textContent = "Signing in...";

  const credentials = Object.fromEntries(new FormData(adminLoginForm).entries());

  try {
    const response = await fetch("/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ role: "admin", ...credentials })
    });
    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || "Unable to sign in. Check your credentials and try again.");
    }

    if (data.requiresVerification) {
      adminLoginForm.hidden = true;
      adminCodeForm.hidden = false;
      adminLoginSubmit.form.reset();
      adminLoginStatus.textContent = data.message;
      return;
    }
    finishAdminSignIn(data.user);
  } catch (error) {
    adminLoginStatus.textContent = error.message || "Unable to reach the server. Check your connection and try again.";
    adminLoginStatus.classList.add("registration-status-error");
  } finally {
    adminLoginSubmit.disabled = false;
    adminLoginSubmit.textContent = "Sign in";
  }
});

adminCodeForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  adminCodeSubmit.disabled = true;
  try {
    const response = await fetch("/api/login/verify-code", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ role: "admin", code: adminVerificationCode.value.trim() })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Unable to verify this code.");
    finishAdminSignIn(data.user);
  } catch (error) {
    adminLoginStatus.textContent = error.message || "Unable to verify this code.";
    adminLoginStatus.classList.add("registration-status-error");
  } finally {
    adminCodeSubmit.disabled = false;
  }
});
