const registrationForm = document.getElementById("registrationForm");
const registrationStatus = document.getElementById("registrationStatus");
const registrationSubmit = document.getElementById("registrationSubmit");
const profilePhotoInput = document.getElementById("realtorProfilePhoto");
const profilePhotoCameraInput = document.getElementById("realtorProfilePhotoCamera");
const profilePhotoValue = document.getElementById("realtorProfilePhotoValue");
const profilePhotoPreview = document.getElementById("realtorProfilePhotoPreview");
const profilePhotoPreviewWrap = document.getElementById("realtorProfilePhotoPreviewWrap");
const dateOfRegistration = new Date();
const localDate = new Date(dateOfRegistration.getTime() - dateOfRegistration.getTimezoneOffset() * 60_000)
  .toISOString()
  .slice(0, 10);

registrationForm.elements.namedItem("DATE OF REG").value = localDate;

function clearProfilePhoto() {
  profilePhotoInput.value = "";
  profilePhotoCameraInput.value = "";
  profilePhotoValue.value = "";
  profilePhotoPreview.src = "";
  profilePhotoPreviewWrap.classList.add("hidden");
}

function handleProfilePhoto(file) {
  if (!file) {
    clearProfilePhoto();
    return;
  }

  if (!["image/jpeg", "image/png", "image/webp", "image/gif"].includes(file.type)) {
    clearProfilePhoto();
    registrationStatus.textContent = "Choose a JPEG, PNG, WebP, or GIF profile picture.";
    registrationStatus.className = "registration-status registration-status-error";
    return;
  }

  if (file.size > 5 * 1024 * 1024) {
    clearProfilePhoto();
    registrationStatus.textContent = "Profile pictures must be smaller than 5 MB.";
    registrationStatus.className = "registration-status registration-status-error";
    return;
  }

  const reader = new FileReader();
  reader.onload = () => {
    const dataUrl = String(reader.result || "");
    profilePhotoValue.value = dataUrl;
    profilePhotoPreview.src = dataUrl;
    profilePhotoPreviewWrap.classList.remove("hidden");
    registrationStatus.textContent = "";
    registrationStatus.className = "registration-status";
  };
  reader.onerror = () => {
    clearProfilePhoto();
    registrationStatus.textContent = "Could not read that picture. Please choose another image.";
    registrationStatus.className = "registration-status registration-status-error";
  };
  reader.readAsDataURL(file);
}

profilePhotoInput.addEventListener("change", (event) => {
  handleProfilePhoto(event.target.files && event.target.files[0]);
});

profilePhotoCameraInput.addEventListener("change", (event) => {
  handleProfilePhoto(event.target.files && event.target.files[0]);
});

registrationForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  registrationStatus.textContent = "";
  registrationStatus.className = "registration-status";
  registrationSubmit.disabled = true;
  registrationSubmit.textContent = "Submitting...";

  const record = Object.fromEntries(new FormData(registrationForm).entries());

  try {
    const response = await fetch("/api/realtors", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(record)
    });
    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || "We couldn't submit your registration. Please try again.");
    }

    registrationForm.reset();
    registrationForm.elements.namedItem("DATE OF REG").value = localDate;
    clearProfilePhoto();
    registrationStatus.textContent = `Thanks for registering. Your realtor ID is ${data.record["REALTOR ID NO"]}. You can now sign in with your phone number or email.`;
    registrationStatus.classList.add("registration-status-success");
  } catch (error) {
    registrationStatus.textContent = error.message || "Unable to reach the server. Check your connection and try again.";
    registrationStatus.classList.add("registration-status-error");
  } finally {
    registrationSubmit.disabled = false;
    registrationSubmit.textContent = "Submit registration";
  }
});
