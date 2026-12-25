# פרסום האתר בדומיין של החברה (Cloudflare Pages)

האתר מתפרסם מהמאגר הפרטי אל `https://portal.femy.co.il`. ההקמה חד-פעמית, חינם, ואחריה כל מיזוג ל-`main` מתפרסם לבד. האתר והמיילים הקיימים של `femy.co.il` לא משתנים: מוסיפים רק רשומת DNS אחת.

## 0. לפני הכול: גיבוי מהכתובת הישנה

רוב הנתונים (משימות, פרויקטים, פרוטוקולים, הגדרות) משותפים דרך ה-Drive ויופיעו באתר החדש אחרי חיבור חשבון Google. **חשבוניות, ושינויים שלא הספיקו להסתנכרן, שמורים רק בדפדפן, תחת הכתובת הישנה.** לכן לא מנקים נתוני גלישה ולא מסירים את האפליקציה הישנה לפני הגיבוי, בכל מכשיר שעבדו בו:

1. מנתקים את המכשיר מהאינטרנט (מצב טיסה).
2. פותחים את האתר בכתובת הישנה. הוא עולה מהעותק ששמור במכשיר.
3. **הגדרות וגיבוי › הורדת קובץ גיבוי**, ושומרים את הקובץ.

את הקובץ שומרים בצד. טעינה שלו באתר החדש מחליפה את הנתונים במכשיר ועלולה לדרוס עדכונים חדשים של משתמשים אחרים, לכן טוענים רק אם חסר משהו.

## 1. יצירת האתר ב-Cloudflare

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

## 2. חיבור הדומיין

הסדר חשוב: קודם ב-Cloudflare ורק אחר כך אצל ספק הדומיין.

1. בפרויקט `femy-portal`: **Custom domains › Set up a custom domain**, מקלידים `portal.femy.co.il` › **Continue**.
2. במקום שבו מנוהל ה-DNS של `femy.co.il` מוסיפים רשומה:

| Type | Name | Value |
|---|---|---|
| CNAME | `portal` | הכתובת שמסתיימת ב-`.pages.dev` משלב 1 |

לא משנים שום רשומה קיימת. מחכים עד שב-Cloudflare הדומיין מופיע כ-Active. אם ה-DNS כבר מנוהל ב-Cloudflare, הרשומה נוספת שם באישור.

## 3. אישור הכתובת החדשה בחיבור ל-Google

1. ב-https://console.cloud.google.com › **APIs & Services › Credentials** › ה-Client `femy-web` › **Authorized JavaScript origins** › מוסיפים `https://portal.femy.co.il` › **Save**.
2. ב-Cloudflare: **Workers & Pages › femy-google › Settings › Variables**, ב-`ALLOWED_ORIGINS`, מחליפים לערך שמופיע ב-[`worker/wrangler.toml`](../worker/wrangler.toml) ושומרים (Deploy). אפשר במקום זה להריץ `npx wrangler deploy` בתיקייה `worker`, אחרי `git pull`.

## 4. בכל מכשיר

נכנסים ל-https://portal.femy.co.il, מתחברים עם אותו משתמש וסיסמה, מחברים פעם אחת את חשבון Google, ומתקינים מחדש את האפליקציה במסך הבית.

## מי יכול לראות את האתר

דומיין של החברה לא הופך את האתר לפרטי. קובצי האתר, כולל `accounts/consultant-accounts.json`, `projects/drive-projects.json`, `protocols/drive-protocols.json` ו-`users-auth.json`, נגישים לכל מי שיודע את הכתובת, גם בלי להתחבר.
