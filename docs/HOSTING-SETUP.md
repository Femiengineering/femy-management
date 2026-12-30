# פרסום הפורטל באחסון של החברה (Hostinger)

היעד: `https://portal.femyeng.com`. כל קובץ באתר, כולל קובצי הנתונים, נמסר רק אחרי כניסה עם אימייל וסיסמה. הבדיקה נעשית בשרת (`portal/public/index.php`), ולא בדפדפן.

## מה מעלים

`node scripts/build-site.mjs` יוצר את `dist/`:

| תיקייה | תוכן |
|---|---|
| `public/` | ה-document root. רק השער (`index.php`) ו-`.htaccess` |
| `site/` | קובצי האתר. השער מגיש אותם אחרי כניסה |
| `private/` | דף הכניסה והמשתמשים. השרת יוצר כאן את `secret.key` ואת `attempts.json` |

## דרישות מהאחסון

1. PHP 8.1 ומעלה, ותעודת SSL פעילה.
2. `portal.femyeng.com` כאתר נפרד, וה-document root שלו הוא `public/`. התיקיות `site/` ו-`private/` חייבות להיות מחוץ לכל document root, גם של `femyeng.com`.
3. ל-PHP יש הרשאת כתיבה בתיקייה `private/`.
4. פריסה חדשה מחליפה את `public/` ואת `site/`, ולא מוחקת את `private/secret.key`. אם הוא נמחק, כולם צריכים להתחבר מחדש.

## בדיקה אחרי כל העלאה ראשונה

בחלון גלישה בסתר, בלי להתחבר, אף אחת מהכתובות לא מציגה נתונים:
`/accounts/consultant-accounts.json`, `/projects/drive-projects.json`, `/protocols/drive-protocols.json`, `/site/index.html`, `/private/users.php`.
אחרי כניסה, `/icons/icon-192.png` נפתח (בחלק מהשרתים `/icons/` תפוס, ואז העבודה בלי רשת לא מותקנת).

## חיבור ל-Google

1. ב-https://console.cloud.google.com/apis/credentials › ה-Client `femy-web` › **Authorized JavaScript origins** › `https://portal.femyeng.com`.
2. פרסום של `femy-google` (`npx wrangler deploy` בתיקייה `worker`), כדי שיכיר את הכתובת מ-`ALLOWED_ORIGINS`.

## משתמשים וסיסמאות

המשתמשים נלקחים מ-`users-auth.json`, עם אותן סיסמאות. החלפת סיסמה או הסרת משתמש שם, ואחריה פריסה, מנתקת את המכשירים המחוברים שלו. אחרי 10 סיסמאות שגויות מאותה כתובת הכניסה נחסמת ל-10 דקות. כניסה נשמרת 30 יום.

`users-auth.json` היה במאגר ציבורי, ולכן אחרי המעבר כדאי להחליף את הסיסמאות.

## מעבר מהכתובת הישנה

ב-GitHub Pages הקבצים גלויים לכולם. כדי לסגור אותם הופכים את המאגר לפרטי, וזה גם מוריד את האתר הישן. **לפני כן**, בכל מכשיר שעבדו בו: **הגדרות וגיבוי › הורדת קובץ גיבוי**. חשבוניות ושינויים שלא סונכרנו שמורים רק בדפדפן, תחת הכתובת הישנה.
