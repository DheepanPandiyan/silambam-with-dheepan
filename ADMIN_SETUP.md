# Admin panel (admin.html)

The admin panel is at `/admin.html` (for example `https://silambam-dheepan1.vercel.app/admin.html`). It is not linked from the public menu and asks search engines not to index it. Only admin accounts can see or change anything in it; the Firestore rules enforce this, not just the page.

It has three tabs:

| Tab | What it does |
|---|---|
| **Students** | The student database: search, filter by location and active/inactive, add a student, click a row to see the profile (details, fees for the last 6 months, attendance this month) and edit it. |
| **Attendance** | Pick a date and location, tap the students who came (or **All present**), then **Save attendance**. Opening the same date and location again shows what was saved, so it can be corrected. |
| **Monthly Fees** | Pick a month: shows paid / total, amount collected and pending. **Mark paid** records the amount, method (Cash / UPI / Bank) and today's date. **Undo** marks it not paid again. |

Students are never deleted from the panel. When someone stops coming, untick **Active student**: they leave the attendance and fee lists but keep their history.

## One-time setup

1. **Publish the rules.** Firebase Console → Firestore Database → Rules: paste the whole `firestore.rules` file and click **Publish**.
2. **Make yourself an admin.**
   1. Open `/admin.html` and sign in with Google. The page says the account is not an admin yet and shows its **UID** with a Copy button.
   2. Firebase Console → Firestore Database → Data → **Start collection** → collection ID `admins`.
   3. Document ID: paste the UID. Add one field, for example `name` (string) = `Dheepan`, and save.
   4. Reload `/admin.html`.

To add another admin (for example another instructor), repeat step 2 with their Google account. To remove an admin, delete their document from `admins`.

## Where the data is stored

| Collection | Document ID | Fields |
|---|---|---|
| `students` | automatic | `name`, `location` (`Arimalam` / `Keelapaniyour` / `Onangudi` / `Online` / `Other`), `phone`, `monthlyFee` (whole rupees), `active`, optional `batch`, `parentName`, `age`, `belt`, `joinDate` (`YYYY-MM-DD`), `address`, `notes`, plus `createdAt`, `updatedAt` |
| `fees` | `{studentId}_{YYYY-MM}` | `studentId`, `month`, `amount`, `method` (`Cash` / `UPI` / `Bank`), `paidOn`, `updatedAt`. No document for a month means not paid. |
| `attendance` | `{YYYY-MM-DD}_{location}` | `date`, `location`, `present` (list of student IDs), `updatedAt` |

These records are separate from `studentProfiles`, which students fill in themselves on **My Profile**.

## Privacy

Student names, phone numbers and fee records are personal information. Give admin access only to people who need it, and keep the Firebase project's own access limited to trusted administrators.
