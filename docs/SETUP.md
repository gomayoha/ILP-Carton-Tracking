# Setup guide — going live

Yohan, this is everything needed to turn the demo into the shared system. Plan on about 30 minutes. Do the steps in order.

---

## Step 1 · Create the Firebase project (5 min)

1. Open <https://console.firebase.google.com> and sign in with the Google account that should own the system.
2. Click **Create a project** and name it `ILP Carton Tracking`.
3. When it asks about **Google Analytics**, switch it **off** (not needed). Click **Create project**.

## Step 2 · Create the database (3 min)

1. In the left menu, open **Build → Firestore Database → Create database**.
2. **Location:** choose `asia-southeast1 (Singapore)`. It's the closest region to Vietnam. It **cannot be changed later**.
3. Choose **Start in production mode** and click **Create**.
4. Open the **Rules** tab. Delete everything there, paste the whole content of [`firestore.rules`](../firestore.rules), and click **Publish**.
   - Don't use "test mode". Test-mode rules expire after 30 days and the app would suddenly stop saving.

## Step 3 · Connect the app (3 min)

1. Click the **gear icon → Project settings**. Under **Your apps**, click the **`</>`** (Web) button.
2. Nickname: `carton-app`. Leave "Firebase Hosting" **unticked**. Click **Register app**.
3. Firebase shows a block of code containing `const firebaseConfig = { ... }`. Copy just the part inside the braces.
4. Open [`src/config.js`](../src/config.js) and replace `export const FIREBASE_CONFIG = null;` with:

   ```js
   export const FIREBASE_CONFIG = {
     apiKey: "…",
     authDomain: "…",
     projectId: "…",
     storageBucket: "…",
     messagingSenderId: "…",
     appId: "…",
   };
   ```

   (Or just paste the config into Claude Code and ask it to do this step.)

> The `apiKey` is **not a password**. Firebase web keys are meant to be public. Data is protected by the rules from Step 2.

## Step 4 · Sign-in: one account per person (10 min)

Customer POs and references for luxury brands are stored here, and every stock change is recorded under the name of the person who made it. Since v1.12.0, sign-in is **always on** (`REQUIRE_LOGIN = true` in `src/config.js`) and every person has their **own** account. Don't share one account per warehouse: the history would no longer say who did what.

1. Firebase → **Build → Authentication → Get started → Sign-in method → Email/Password → Enable → Save**.
2. **Users → Add user**: one account per person (email + password). The email must be a real address of that person or a company one; the app shows it in the history.
3. **Settings → Authorized domains → Add domain**, then add `gomayoha.github.io`.
4. **The first admin (once, by hand).** Firebase → Firestore Database → **Start collection** `staff` → Document ID = your sign-in email in **lower case** → fields:
   - `role` (string) = `admin`
   - `whs` (array) = leave empty (an admin may work in every warehouse)
   - `name` (string) = your name
   - `active` (boolean) = `true`
5. Everyone else: sign in to the app as that admin → **Settings → Staff accounts** → add the person's email, role and warehouses.
   - **Operator**: scans and saves records in the ticked warehouses only. A transfer or a raw-material issue needs **both** warehouses ticked.
   - **Supervisor**: the same, plus may raise a saved pick list and import the item list.
   - **Admin**: everything, plus shared settings and the staff list.
   - Untick **Active** when someone leaves: they can no longer read or save anything. Their history stays.

Someone who signs in but is not on the staff list sees "No access yet" and cannot read any record.

## Step 5 · Publish the app on GitHub Pages (10 min)

This is the same way your Production Review site is published.

1. Open **GitHub Desktop → File → Add local repository**, choose this `QR WAREHOUSE` folder, and click **create a repository** when asked.
   - Name: `ILP-Carton-Tracking`. Leave the other settings as they are. Click **Create repository**.
2. **Check the file list before committing.** There must be **no** `.xlsx` files and **no** `reference/` folder. The `.gitignore` file blocks them, but look anyway: those files contain customer data.
3. Commit, then click **Publish repository**. Untick **Keep this code private** (free GitHub Pages needs a public repository; data stays in Firebase, not in the code).
4. On github.com, open the repository → **Settings → Pages**. Under **Build and deployment**, choose **Deploy from a branch → `main` → `/ (root)` → Save**.
5. After 1–2 minutes the app is live at **<https://gomayoha.github.io/ILP-Carton-Tracking/>**.
   - If you use a different repository name, update `APP_URL` in `src/config.js`. It's printed inside every QR code.

## Step 6 · First use (5 min)

1. Open the link on the warehouse PC. Go to **Items → Import from Excel**, select both **STOCK REPORT Print** and **STOCK REPORT Trading**, then click **Read files → Import**. This loads about 15,600 items.
2. **Settings → Numbering & defaults:** set **Last number used** for handoff slips to the last paper slip number actually used. The app continues from there.
3. **Settings → This device:** pick the label size for that PC's printer and click **Print a test label**. In the print dialog, set margins to **None** and scale to **100%**.
4. On each phone: open the link, then **Share → Add to Home Screen** (iPhone) or **⋮ → Install app** (Android). After that it opens like an app and works offline.

---

## Updating the app later

Ask Claude Code for the change, then commit and push in GitHub Desktop. Every device updates itself the next time the app is opened.
Claude Code should bump `VERSION` in `sw.js` on every release so phones fetch the new files.

### Releasing v1.14.0 (server posting + personal accounts): rules and app go out together

v1.14.0 (v1.13.0 + round 8: traceable repacking, safer receipt retries, the history / receipt / print fields of a record protected on every edit) makes the server accept stock changes one at a time per warehouse, refuses permanent deletion (void stays), and needs every person signed in with their own account. It needs the new `firestore.rules`. Old app versions cannot save under the new rules, and the new app cannot save under the old rules. So do it in this order, when nobody is saving:

1. **Before**: make the accounts and the first admin (Step 4, points 1–5). Without a `staff` entry nobody can read or save after step 3.
2. In GitHub Desktop, press **Push** (v1.14.0 goes to GitHub Pages; give it 1–2 minutes).
3. Straight after, in Firebase → Firestore Database → **Rules**: delete everything, paste the whole new `firestore.rules`, click **Publish**. (There is nothing to swap any more: sign-in is built in.)
4. **Seal the old records (admin, once).** Sign in as the admin → **Settings → Old records (before v1.12.0) → List the old records on the server**. These are the records saved before posting existed (no posting numbers). Check them against the Excel stock report and note any wrong one. Then tick the box and press **Seal the old records**. Until this is done, **nothing can be saved** (the server refuses, voids included), because a phone could not tell whether it is missing one of them. Right after sealing, before the warehouses start, void the wrong old records you noted (the seal keeps them listed; voided ones simply count for nothing). After sealing, every phone fetches any old record it lacks before it saves.
5. On each phone, close and reopen the app (it shows "A new version is ready" once; reopen again if needed), sign in with that person's account, and make one test save, e.g. a stock count of an empty test shelf. Check it shows "Synced".

If a phone still on the old version tries to save, the server refuses it and the red "server refused" banner shows. Reopen the app to update, then redo the work.

**Extra cost:** per save (not per carton): 1 read and 1 write per warehouse it touches, plus 1 read and 1 write for the save's receipt (`ops`). A few hundred a day at normal volume, far inside the free plan.

**What the rules cannot check (known limit).** Firestore rules cannot add up quantities across records. A person with a valid account who builds a request by hand (outside the app) could still post a correctly numbered record that takes more than a carton holds. The app itself never does this, every phone would show it in red ("Not counted in stock" / "Stock conflict"), and the history names the account. Closing this fully needs a small server program (Firebase Cloud Functions), which needs the paid Blaze plan (a payment card; cents per day at this volume). **Decision (Yohan, 9 Dec 2026): no server program for now; supervised pilot.** The pilot follows the rules below. Revisit the decision before the Excel stock report is dropped, or as soon as a record turns up that the app did not make.

### Pilot rules (supervised pilot, decided 9 Dec 2026)

1. **The Excel stock report stays the official stock.** The warehouse keeps it exactly as today. The app runs alongside it and is checked against it.
2. **Goods leave on today's papers.** The packing list / delivery note (PXK) and the warehouse manager's approval decide what ships. The app records the shipment by scanning; it does not authorise it.
3. **Accounts only for named people.** One account per person (Step 4). Give supervisor or admin only to the few people who need it. Switch an account off (Settings → Staff accounts) the day someone leaves.
4. **Daily check (supervisor, end of the day):** open the app. Any red banner ("Stock conflict", "Not counted in stock", "Server refused") is looked at the same day: open the record it names, find out what happened, void the wrong record, and note it in the Excel remark.
5. **Weekly check (warehouse manager):** export the Stock data Excel from the app and compare a few items and shelves with the Excel stock report. Any difference is explained before the next week.
6. **Stickers stay valid.** A sticker only carries the carton number, so labelling existing stock (30 Dec 2026) is not lost whatever is decided later about the server.

## Free-plan limits (Firebase Spark)

50,000 reads and 20,000 writes per day, plus 1 GB storage. The app is built to stay far below this: phones only download what changed since they last synced. As a rough guide, 20 users doing a normal day's work use well under 10% of it. If you ever need more, the Blaze plan charges per use (cents per day at this volume) and needs a payment card.
