# חיבור חשבון הזום של החברה

לשונית **פגישות** באתר פותחת פגישות זום בחשבון הזום של החברה (חשבון אחד קבוע לכולם). כשקובעים "פגישת זום":

1. השרת (התיקייה `worker/`, אותו שרת של החיבור הקבוע ל-Google) פותח פגישה בזום ומקבל את הקישור.
2. האתר מוסיף את הפגישה ליומן Google של מי שקבע אותה, עם הקישור לזום במיקום ובתיאור.
3. Google Calendar שולח זימון לכל המשתתפים, עם הקישור.

מפתחות הזום נשמרים רק בשרת, כסודות. הם לא נכנסים לשום קובץ במאגר ולא מגיעים לדפדפן. רק מי שמחובר לאתר עם חשבון ה-Google שלו יכול לפתוח פגישה.

ההגדרה נעשית פעם אחת, על ידי מנהל חשבון הזום של החברה. זמן משוער: כ-10 דקות.

## 1. יצירת אפליקציה ב-Zoom Marketplace

1. נכנסים ל-https://marketplace.zoom.us עם חשבון הזום של החברה (משתמש Owner או Admin).
2. למעלה: **Develop › Build App**.
3. בוחרים **Server-to-Server OAuth App** › **Create**. שם: `femy-management`.
4. בעמוד **App Credentials** מעתיקים שלושה ערכים: **Account ID**, **Client ID**, **Client Secret**. **אל תדביקו אותם באף קובץ במאגר.**
5. **Information**: ממלאים שם חברה, שם ומייל של איש קשר › **Continue**.
6. **Scopes › Add Scopes**, ומוסיפים:

| הרשאה | למה |
|---|---|
| `meeting:write:meeting:admin` | פתיחת פגישה חדשה בחשבון |
| `meeting:read:list_meetings:admin` | הצגת הפגישות הקרובות שבחשבון הזום בלשונית "פגישות" |

   (בחשבונות ישנים השמות הם `meeting:write:admin` ו-`meeting:read:admin`.)
7. **Activation › Activate your app**.

## 2. הכנסת המפתחות לשרת

במחשב שממנו הוקם השרת (שלב 7 ב-[GOOGLE-SETUP.md](GOOGLE-SETUP.md)), בתיקייה `worker` של המאגר:

```
npx wrangler secret put ZOOM_ACCOUNT_ID
npx wrangler secret put ZOOM_CLIENT_ID
npx wrangler secret put ZOOM_CLIENT_SECRET
npx wrangler deploy
```

כל פקודה מבקשת להדביק את הערך המתאים מהשלב הקודם.

**רשות:** הפגישות נפתחות על שם המשתמש שיצר את האפליקציה בזום. כדי שייפתחו על שם משתמש זום אחר בחשבון, מוסיפים ב-`worker/wrangler.toml`, תחת `[vars]`, את השורה `ZOOM_USER = "<המייל של המשתמש בזום>"`, ומריצים שוב `npx wrangler deploy`.

## 3. בדיקה

נכנסים לאתר › **פגישות** › **+ פגישה/אירוע חדש**. הכפתור "🎥 פגישת זום" פעיל (אם הוא אפור, השרת עוד לא מכיר את המפתחות). קובעים פגישה לעצמכם ובודקים שהגיע זימון עם הקישור.

## אנשי הקשר של Google בבחירת המשתתפים

כדי שבבחירת המשתתפים יופיעו גם אנשי הקשר מ-Google (ולא רק אנשי הקשר של האתר והמשתתפים מפגישות קודמות):

1. ב-Google Cloud של האתר: **APIs & Services › Library** › **People API** › **Enable**.
2. במסך ההסכמה (**Data access › Add or remove scopes**) מוסיפים את `.../auth/contacts.readonly` ואת `.../auth/contacts.other.readonly`.
3. כל משתמש לוחץ פעם אחת בטופס הפגישה על "אישור גישה לאנשי הקשר" ומאשר בחלון של Google.
