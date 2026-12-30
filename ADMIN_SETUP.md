# Admin panel (admin.html)

The admin panel is at `/admin.html` (for example `https://silambam-dheepan1.vercel.app/admin.html`). It is not linked from the public menu and asks search engines not to index it. Only admin accounts can see or change anything in it; the Firestore rules enforce this, not just the page.

It has three tabs:

| Tab | What it does |
|---|---|
| **Students** | The student database: search, filter by location and active/inactive, add a student, click a row to see the profile (details, fees for the last 6 months, attendance this month) and edit it. |
| **Attendance** | Pick a date and location, tap the students who came (or **All present**), then **Save attendance**. Opening the same date and location again shows what was saved, so it can be corrected. |
| **Monthly Fees** | Pick a month: shows paid / total, amount collected and pending. **Mark paid** records the amount, method (Cash / UPI / Bank) and today's date. **Undo** marks it not paid again. |

### Student status

Each student is **Regular**, **Irregular** or **Discontinued**. Change it with the buttons at the top of the student's profile.

| Status | Attendance & Monthly Fees lists | In the database |
|---|---|---|
| Regular | Listed | Yes |
| Irregular | Not listed (tap **Back to regular** when they return, then take attendance and collect fees as usual) | Yes, with all history |
| Discontinued | Not listed | Yes, until you press **Delete student**, which removes the student and their fee records permanently |

Free students are never in the Monthly Fees list. A student who already paid for a month still shows in that month's fee list even if their status changes.

## One-time setup

1. **Publish the rules.** Firebase Console → Firestore Database → Rules: paste the whole `firestore.rules` file and click **Publish**.
2. **Turn on password sign-in.** Firebase Console → Authentication → Sign-in method → enable **Email/Password** (skip if it is already on).
3. **Create the admin login.** Admins sign in with a **mobile number and password**. Firebase stores the password securely (hashed); it is never kept in the website code or in a Firestore document.
   1. Firebase Console → Authentication → Users → **Add user**.
   2. Email: your 10-digit mobile number followed by `@admin.dma-silambam.firebaseapp.com`, for example `9876543210@admin.dma-silambam.firebaseapp.com`. No email is ever sent to this address; it is only the login name.
   3. Password: the fixed admin password (at least 6 characters; use a long one that is not used anywhere else). Click **Add user**.
   4. Copy the new user's **User UID** from the Users list.
4. **Make that login an admin.**
   1. Firebase Console → Firestore Database → Data → **Start collection** → collection ID `admins`.
   2. Document ID: paste the UID. Add one field, for example `name` (string) = `Dheepan`, and save.
5. Open `/admin.html`, enter the mobile number (with or without +91) and the password, and click **Sign in**.

If a login works but is not in `admins`, the page says so and shows its UID with a Copy button.

- **Another admin** (for example another instructor): repeat steps 3 and 4 with their mobile number.
- **Change or reset a password:** Authentication → Users → the admin's row → ⋮ menu → **Reset password** cannot email this address, so choose **Delete account**, then add the user again with the new password and update the UID in `admins`. (Or change it with a short script using the Firebase Admin SDK.)
- **Remove an admin:** delete their document from `admins`, and disable or delete their user in Authentication.
- Firebase blocks sign-in for a while after many wrong passwords.

**Testing on your computer (`localhost`):** the Firebase API key only allows sign-in from the live website, so on `http://localhost:5500` sign-in shows "Firebase blocked sign-in from this website address". To test locally, open Google Cloud Console → APIs & Services → Credentials → the "Browser key" for `dma-silambam` → Website restrictions, and add `http://localhost:5500/*`. Remove it again when you are done if you like.

## Where the data is stored

| Collection | Document ID | Fields |
|---|---|---|
| `students` | automatic | `name`, `location` (`Arimalam` / `Keelapaniyour` / `Onangudi` / `Online` / `Other`), `phone`, `monthlyFee` (whole rupees), `active`, optional `batch`, `parentName`, `age`, `belt`, `joinDate` (`YYYY-MM-DD`), `address`, `notes`, plus `createdAt`, `updatedAt` |
| `fees` | `{studentId}_{YYYY-MM}` | `studentId`, `month`, `amount`, `method` (`Cash` / `UPI` / `Bank`), `paidOn`, `updatedAt`. No document for a month means not paid. |
| `attendance` | `{YYYY-MM-DD}_{location}` | `date`, `location`, `present` (list of student IDs), `updatedAt` |

These records are separate from `studentProfiles`, which students fill in themselves on **My Profile**.

## Without internet

After the admin page has been opened once with internet, it opens without it, shows the records loaded last and lets an admin mark attendance, collect fees and change students and belt lists. Signing in and sending WhatsApp messages need internet. A change is saved only if the same record was not changed on another phone meanwhile; otherwise the admin is asked to check it. `admin-sw.js` keeps the page's files (it covers `admin.html` only, not the course website) and `offline.js` handles the records and the classes waiting to be sent. Signing out deletes the records from the phone. To take offline use away again, follow the note at the top of `admin-sw.js`; do not just delete the file.

## Privacy

Student names, phone numbers and fee records are personal information. Give admin access only to people who need it, and keep the Firebase project's own access limited to trusted administrators.
