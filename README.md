# APK Builder

سایت ساخت APK از HTML/ZIP.

## اجرا

    docker compose up --build

سپس مرورگر: http://localhost:3000

## نحوه استفاده

1. فایل ZIP پروژه HTML خود را بسازید (با index.html در ریشه)
2. فرم را پر کنید (نام، آیکون، نسخه، پکیج)
3. دکمه ساخت APK را بزنید
4. منتظر بمانید و APK را دانلود کنید

## نکات

- خروجی debug APK است (برای نصب شخصی مناسب)
- برای Google Play نیاز به release signing دارد
- فایل‌های موقت هر یک ساعت پاک می‌شوند