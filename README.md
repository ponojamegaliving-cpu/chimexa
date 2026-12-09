# Realtor Referral App

This project is a starter web app based on the field names from the Access file:

- [REALTORS NAME]
- [DATE OF REG]
- [REALTOR ID NO]
- [GENDER]
- [DATE OF BIRTH]
- [ADDRESS OF REALTOR]
- [REALTOR PHONE NO]
- [REALTOR EMAIL ADDRESS]
- [COUNTRY OF LOCATION]
- [PLACE OF REG]
- [STATE CODE]
- [STATIONED CITY/LGA]
- [REG PAYMENT]
- [BANK A/C NO]
- [BANK A/C NAME]
- [BANK]
- [REALTOR NEXT OF KIN NAME]
- [NEXT OF KIN ADDRESS]
- [NEXT OF KIN PHONE NO]
- [REFEREE NAME]
- [REFEREE ID NO]
- [REFEREE PHONE NO]
- [REFEREE BANK NAME]
- [REFEREE BANK A/C NO]
- [REFEREE A/C NAME]
- [INCENTIVE PAYMENT (YES/NO)]

## Features

- Realtor and referrer login by SMS verification code
- Public realtor registration at `/register.html`
- Optional realtor profile pictures during public registration, from the gallery or a selfie camera, stored with the realtor record
- Property marketplace at `/properties.html` with search, favorites, maps, and realtor contact links
- Realtor property submissions with administrator approval at `/properties/manage`
- Separate administrator sign-in at `/admin`
- Administrator sign-in uses a password and production SMS verification
- Signed, expiring HttpOnly sessions protect admin operations and role-specific dashboards
- Admin dashboard shows all records
- Referrer dashboard shows only records assigned to that referrer phone number
- Realtor dashboard shows only their own record
- Masks bank account numbers on realtor self-service dashboards
- Admin lead tracking, payment/commission ledger, and audit history at `/admin/operations`
- SQL Server persistence for realtor and property records, leads, ledger entries, and audit events
- Versioned API endpoints under `/api/v1` (legacy `/api` endpoints remain available)
- Admin AI assistant uses a local Ollama model by default
- Frontend is served by the same Express server
- Realtor photo intake uses local Ollama vision AI with browser OCR fallback; no cloud API key is required
- Admin registration-form screening runs on a separate vision API and reviews the front and back together

## Run it

1. Install Node.js and npm.
2. Open the project folder.
3. Copy `.env.example` to `.env` and set `ADMIN_NAME` and a unique `ADMIN_PASSWORD`. For local realtor/referrer SMS sign-in, configure the Twilio variables. Do not copy production secrets into source control.
4. Run:

```bash
npm install
npm start
```

5. Open:

```text
http://localhost:5000
```

## Run it in Expo Go

The `mobile/` folder contains an Expo app that opens the existing web app in a mobile WebView.
The app and its API continue to run on the Node.js server; the mobile app does not start its own
backend.

1. Start the backend from the project root:

   ```bash
   npm start
   ```

2. In another terminal, start Expo:

   ```bash
   cd mobile
   npm install
   npx expo start
   ```

3. Install Expo Go on your phone and scan the QR code.
4. When prompted, enter the server address. For a local computer, use its Wi-Fi IP address and
   port, for example `http://192.168.1.25:5000` (not `localhost`). Keep the phone and computer on
   the same Wi-Fi network and allow Node.js through the computer's firewall. For a deployed server,
   use its HTTPS URL.

The server address is saved on the device. Tap **Server** in the app header to change it. Local
HTTP is enabled to support development on a trusted local network; use HTTPS for public deployments.

## Public deployment

This project is ready to deploy to a public host such as Render, Railway, Fly.io, Azure, or any VPS.

Recommended deployment steps:

1. Set the environment variables in your host dashboard:
   - `PORT`
   - `HOST=0.0.0.0`
   - `ADMIN_NAME`
   - `ADMIN_PASSWORD` (unique and at least 12 characters)
   - `ADMIN_PHONE` (international number for administrator verification)
   - `SESSION_SECRET` (random secret of at least 32 characters)
   - `DB_SERVER`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`
   - `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER`
   - Optional `CORS_ORIGINS` for separately hosted browser frontends
   - Optional legacy Google Sheets variables: `GOOGLE_SHEET_ID`, `GOOGLE_SHEET_NAME`, `GOOGLE_SERVICE_ACCOUNT_EMAIL`, `GOOGLE_PRIVATE_KEY`
   - `FORM_VISION_API_KEY` if using the external form-screening provider on a hosted deployment
2. Use the included `render.yaml`, `Dockerfile`, or `Procfile` for deployment.
3. Point your domain or public URL to the deployed service.
4. Keep the app behind HTTPS and do not store secrets in source control.

The app will bind to `0.0.0.0` on deployment so it can accept external traffic.
SQL Server is used when all `DB_*` connection settings are present. The server applies the SQL files in `server/migrations` at startup. Production readiness reports unavailable until SQL Server, administrator credentials, session signing, and Twilio are configured. Google Sheets/CSV remains a legacy development fallback, not a production database.

To migrate the current local CSV into SQL Server, back up both the source and destination first, then run a dry run:

```bash
npm run migrate:realtors -- --source=csv
```

For Google Sheets as the source, use `--source=google` with read access configured. A dry run only reads the source. Add `--apply` only after verifying the source and target; applying replaces the SQL Server realtor-record set. Property submissions are stored in SQL Server once configured. Keep automated database backups and regularly test a restore.

If submitted listings already exist in `server/properties.json`, review and migrate them separately:

```bash
npm run migrate:properties
npm run migrate:properties -- --apply
```

The property migration requires the JSON file to exist and replaces submitted listings in SQL Server when `--apply` is used. Back up the SQL database and source files before applying either migration.

Production realtor/referrer sign-in uses Twilio SMS verification. Admin sign-in uses the configured password followed by an SMS code to `ADMIN_PHONE`. Codes expire after five minutes and are single-use. Current OTP rate limits and challenges are process-local; run one app instance until a shared challenge/session store is added. Sessions are signed, expire after eight hours, and use HttpOnly/SameSite cookies; HTTPS deployments add the Secure cookie flag.

The admin operations page supports lead follow-up and a manual payment/commission ledger. It records amounts and statuses only; it does not collect or verify payments. Audit events for these workflows are stored in SQL Server. No email sender, live payment processor, automatic follow-up scheduler, malware scanner, or formal data-retention/deletion workflow is configured. Set and test an organization-specific privacy and retention policy before production use.

Profile photos remain stored with Realtor records (in SQL Server when configured); property photos are HTTPS URLs. This change does not add a separate object-storage service.
The admin AI assistant uses `qwen2.5vl:3b` through Ollama by default; set `OLLAMA_CHAT_MODEL` to another installed chat-capable model if desired. To use OpenAI instead, set `AI_CHAT_PROVIDER=openai` and configure `OPENAI_API_KEY` (and optionally `OPENAI_MODEL`). The assistant sends up to 50 realtor records with each prompt to the selected provider.
Photo text recognition uses the OCR engine and English language model served by this app. Images are processed in the browser and are not sent to an external AI service.
For local vision AI, install Ollama and run `ollama pull qwen2.5vl:3b`; keep Ollama running while using photo intake. The app calls the local Ollama service at `http://127.0.0.1:11434` and falls back to browser OCR if it is unavailable. Optional server variables are `OLLAMA_HOST` and `OLLAMA_VISION_MODEL`.

## Property marketplace

Open `/properties.html` to browse and filter Crystal Garden Estate land for sale. The marketplace uses the estate's green-and-gold branding and is for land sales only; homes, apartments, commercial buildings, rentals, and shortlets are not accepted. The estate logo, gallery photos, and seven featured listing photos are bundled under `public/assets/estate`, so they load from this app rather than depending on the estate website being available. Featured properties include Crown City Ukwulu, Hez Haven Homes, Airport Villa Phase 2 Extension, Ana-Eri Aku Extension, Odumba Luxury City, Smart City, and Fruitful City Extension. A local estate directory includes the 21 estates shown on the official listings page when reviewed, with website snapshot prices and locations. The app does not synchronize automatically; confirm current price, availability, title, and plot size with the estate before purchase.

The hamburger navigation follows the official site's **Main Menu** pattern, with an expandable **About Us** submenu and local destinations for company information, estate directory, buyer information, FAQ, blog summary, gallery, and contact details. **Realtor Portal** replaces **Register & Earn** and links to this app's portal at `/`; the external buyer login is not reproduced because this app has no buyer authentication. Property details stay in the app; phone, WhatsApp, and map actions may open their respective services. Company-reported figures, amenities, title descriptions, prices, and availability are identified as claims or snapshots and should be independently confirmed. The app does not collect property payments or publish payment account details. The website's published contact details are +234 707 799 0332, +234 816 114 2356, and +234 906 993 8837.

Registered realtors sign in with an SMS code before submitting land; submissions remain private until an administrator approves them at `/properties/manage`. Administrators can publish realtor-submitted land directly. Production administrator access requires `ADMIN_NAME`, `ADMIN_PASSWORD`, `ADMIN_PHONE`, and Twilio configuration. Official website listings are protected from accidental edits and deletions in the realtor admin page. Older saved listings for homes or rentals are hidden from public search.

Property records are stored in SQL Server when configured, otherwise in `server/properties.json`. The local-file fallback requires persistent storage when deployed. Property photos are supplied as HTTPS image URLs, not uploaded to this server. Public deployment should use HTTPS.

## Registration-form screening

The admin Realtor page links to a front-and-back registration-form screening page. It runs Tesseract OCR locally in the browser, then sends the recognized front/back text to the local Ollama model by default (`qwen2.5vl:3b`) for structuring. It does not send existing Realtor records as AI context. The AI uses only the existing field names and their order as the output format. It suggests values for an editable review table; saving a record is a separate, explicit action. Form photos are not forwarded to an external vision provider by default.

Keep Ollama running and install the model with `ollama pull qwen2.5vl:3b`; set `OLLAMA_CHAT_MODEL` to use another installed chat-capable model. To opt into the external OpenAI-compatible vision provider instead, set `FORM_VISION_PROVIDER=openai`, `FORM_VISION_API_KEY`, and optionally `FORM_VISION_API_URL` and `FORM_VISION_MODEL`. The included Render configuration selects this external mode because Ollama is not installed in the hosted service by default. In external mode, form images are sent to the configured service; review its privacy and retention terms first. Screening and saving require an authenticated administrator session. Images are not stored by this page. The screening endpoint is limited to five requests per IP address per minute.

## Notes

This is a working starter app. For production, migrate the sample or current CSV/Google Sheets records to SQL Server and configure backups, monitoring, privacy controls, and a tested recovery process.
