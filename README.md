# POS App (Register POS)

Static point-of-sale web app (the till). Syncs sales and data to Firebase via `cloud.js`.

## How sign-in works
1. **First page = Register**: email, business name, password (creates the business account in Firebase Auth).
2. Create the first **manager** (name + passcode, 4 to 8 digits) on that till.
3. From then on the till shows a **passcode-only** sign-in. More users (name + passcode + role) are created in the **Back Office > Staff** page and sync to every till.
4. A new till for an existing business: **Sign in** (email + password) once; the users sync down automatically.
5. Forgot a passcode? **Owner sign-in** on the passcode screen (account password) opens the register as manager.

Passcodes are stored only as salted SHA-256 hashes. After 5 wrong attempts the till locks sign-in for 30 s.

## Files
- `index.html` – the POS app
- `cloud.js` – registration / sign-in page + Firebase sync
- `cloud-config.js` – Firebase web config + Back Office URL
- `firestore.rules` – Firestore security rules (shared with the Back Office; publish once in the Firebase console)

## Setup
- Firebase console > Authentication > Sign-in method: enable **Email/Password**.
- Host as static files (Vercel / Netlify / GitHub Pages). No build step.

## Firebase setup (once)
1. **Authentication** > Get started > Sign-in method > **Email/Password** > Enable (leave "Email link" off) > Save.
2. **Firestore Database** > Create database (production mode) > **Rules** tab > paste `firestore.rules` > Publish.
3. Authentication > Settings > Authorized domains: add your POS and Back Office domains (e.g. `*.vercel.app` hosts).
Keep "Enable create (sign-up)" ON (Authentication > Settings > User actions) because the POS Register page uses it.
