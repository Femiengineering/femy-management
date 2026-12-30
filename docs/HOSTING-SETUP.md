# פרסום האתר בדומיין של החברה (GitHub Pages)

האתר מתפרסם מהמאגר אל `https://portal.femy.co.il`. ההקמה חד-פעמית, חינם, ואחריה כל מיזוג ל-`main` מתפרסם לבד. האתר והמיילים הקיימים של `femy.co.il` לא משתנים: מוסיפים רק רשומת DNS אחת.

הסדר חשוב: שלבים 1 ו-2 לפני שהקובץ `CNAME` מגיע ל-`main`. מרגע שהוא שם, הכתובת הישנה מפנה לחדשה.

## 1. אישור הכתובת החדשה בחיבור ל-Google

ב-https://console.cloud.google.com/apis/credentials › ה-Client `femy-web` › **Authorized JavaScript origins** › **Add URI** › `https://portal.femy.co.il` › **Save**. את הכתובת הקיימת לא מוחקים.

השרת `femy-google` כבר מכיר את הכתובת החדשה (`ALLOWED_ORIGINS` ב-[`worker/wrangler.toml`](../worker/wrangler.toml)).

## 2. רשומת DNS

ה-DNS של `femy.co.il` מנוהל ב-LiveDns (`park1.livedns.co.il`). מוסיפים רשומה אחת, ולא משנים אף רשומה קיימת:

| Type | Name | Value |
|---|---|---|
| CNAME | `portal` | `femiengineering.github.io` |

בלי `https://` ובלי `/femy-management`.

## 3. חיבור הדומיין

הקובץ `CNAME` בשורש המאגר מכיל `portal.femy.co.il`, ו-GitHub Pages לוקח ממנו את הכתובת. GitHub מנפיק תעודת אבטחה, בדרך כלל תוך פחות משעה (לפעמים עד יממה). אחר כך מסמנים **Enforce HTTPS** ב-https://github.com/femiengineering/femy-management/settings/pages.

## 4. בכל מכשיר

1. במכשיר שעבדו בו, הכתובת הישנה ממשיכה להיפתח עם מה ששמור בו, ומופיעה הודעה על המעבר. **חשבוניות ושינויים שלא סונכרנו שמורים רק שם**, לכן קודם **הגדרות וגיבוי › הורדת קובץ גיבוי**.
2. נכנסים ל-https://portal.femy.co.il, מתחברים עם אותו משתמש וסיסמה, מחברים פעם אחת את חשבון Google, ומתקינים מחדש את האפליקציה במסך הבית.

את קובץ הגיבוי טוענים באתר החדש רק אם חסר משהו: הטעינה מחליפה את הנתונים במכשיר ועלולה לדרוס עדכונים של אחרים.

## מי יכול לראות את האתר

דומיין של החברה לא הופך את האתר לפרטי. המאגר ציבורי, וקובצי האתר, כולל `accounts/consultant-accounts.json`, `projects/drive-projects.json`, `protocols/drive-protocols.json` ו-`users-auth.json`, נגישים לכל אחד גם בלי להתחבר.

## בעתיד: מאגר פרטי דרך Cloudflare Pages

GitHub Pages החינמי עובד רק עם מאגר ציבורי. כדי להפוך את המאגר לפרטי בלי לשנות את הכתובת, מעבירים קודם את הפרסום ל-Cloudflare. הסקריפט `scripts/build-site.sh` מעתיק ל-`dist/` רק את קובצי האתר, ולכן קובץ חדש שהאתר טוען צריך להתווסף גם שם.

### א. יצירת האתר ב-Cloudflare

1. ב-https://dash.cloudflare.com, בחשבון שבו נמצא `femy-google`: **Workers & Pages › Create application**, ובתחתית העמוד ממשיכים ל-**Pages › Import an existing Git repository**.
2. בוחרים **GitHub**, מאשרים גישה למאגר `femy-management` ובוחרים אותו.
3. הגדרות:

| שדה | ערך |
|---|---|
| Project name | `femy-portal` |
| Production branch | `main` |
| Framework preset | None |
| Build command | `sh scripts/build-site.sh` |
| Build output directory | `dist` |

4. **Save and Deploy**. בסוף מופיעה כתובת שמסתיימת ב-`.pages.dev`.
5. בהגדרות הפרויקט, בהגדרות הענפים (Branch control), מכבים פרסום של ענפי Preview. בלי זה כל ענף עבודה מתפרסם בכתובת משלו ונספר במכסה החינמית של 500 פרסומים בחודש.

### ב. חיבור הדומיין

הסדר חשוב: קודם ב-Cloudflare ורק אחר כך אצל ספק הדומיין.

1. בפרויקט `femy-portal`: **Custom domains › Set up a custom domain**, מקלידים `portal.femy.co.il` › **Continue**.
2. במקום שבו מנוהל ה-DNS של `femy.co.il` מחליפים את הערך ברשומת `portal`:

| Type | Name | Value |
|---|---|---|
| CNAME | `portal` | הכתובת שמסתיימת ב-`.pages.dev` משלב א |

לא משנים שום רשומה אחרת. מחכים עד שב-Cloudflare הדומיין מופיע כ-Active. אם ה-DNS כבר מנוהל ב-Cloudflare, הרשומה נוספת שם באישור.
