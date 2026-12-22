# מפתח Claude אחד לכל החברה

המפתח נשמר כסוד בשרת הקיים `femy-google` ב-Cloudflare. העוזר וסריקת המיילים היומית פונים ל-Claude דרך השרת, והמשתמשים לא מזינים מפתח ולא רואים אותו. כל השימוש מחויב בחשבון ה-API שבו נוצר המפתח.

הכול נעשה פעם אחת, בדפדפן. צריך את חשבון ה-Cloudflare שבו השרת נמצא.

## 1. יצירת מפתח

1. נכנסים ל-https://console.anthropic.com/settings/keys, לוחצים **Create Key** ומעתיקים את המפתח (מתחיל ב-`sk-ant-`).
2. מוודאים שיש קרדיט בחשבון. מומלץ להגדיר שם גם תקרת הוצאה חודשית.

## 2. הכנסת המפתח לשרת

1. נכנסים ל-https://dash.cloudflare.com, ואז **Workers & Pages › femy-google › Settings › Variables and Secrets**.
2. לוחצים **Add** ובוחרים סוג **Secret**.
3. בשם כותבים בדיוק `ANTHROPIC_API_KEY`, בערך מדביקים את המפתח, ושומרים (**Deploy**).

אין לכתוב את המפתח בקובץ כלשהו במאגר.

## 3. חיבור השרת לגיטהב, כדי שיתעדכן לבד

הסוד לבדו לא מספיק: בשרת צריך לרוץ גם הקוד החדש. אחרי החיבור הזה כל עדכון של השרת במאגר מתפרסם לבד.

1. באותו מקום: **Settings › Builds › Connect**, ובוחרים את המאגר `Femiengineering/femy-management`.
2. ממלאים:
   - **Git branch:** `main`
   - **Build command:** ריק
   - **Deploy command:** `npx wrangler deploy`
   - **Root directory:** `worker`
3. שומרים. הפרסום הראשון קורה בעדכון הבא של `main`.

במקום זה אפשר לפרסם ידנית מהמחשב שממנו הוקם השרת: `git pull`, ואז `npx wrangler deploy` בתיקייה `worker`.

## 4. מי רשאי להשתמש

השרת מקבל בקשות רק מחשבונות Google שמחוברים באתר ורשומים ב-`AI_ALLOWED` בקובץ [`worker/wrangler.toml`](../worker/wrangler.toml). ברירת המחדל היא כל כתובת `@femy.co.il`. מוסיפים כתובת אחרת אחרי פסיק: `AI_ALLOWED = "@femy.co.il,name@gmail.com"`.

## 5. בדיקה

בעמוד **הגדרות וגיבוי** באתר, בכרטיס "עוזר Claude", מופיע "פעיל לכל המשתמשים".
