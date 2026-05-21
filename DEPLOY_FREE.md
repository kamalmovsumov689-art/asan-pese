# ASAN PEŞƏ pulsuz deploy

Bu layihə pulsuz işləyə bilər, amma real data üçün mütləq pulsuz cloud database lazımdır.
Free hosting filesystem-i çox vaxt silinir və ya yenidən deploy-da sıfırlanır.

## Tövsiyə olunan zero-cost stack

- App hosting: Render Free Web Service
- Database: MongoDB Atlas M0 Free
- Push/PWA: brauzer notification + service worker
- Payment/SMS/Email automation: yoxdur

## 1. MongoDB Atlas M0 yarat

1. MongoDB Atlas hesabı aç.
2. `M0 Free` cluster yarat.
3. Database user yarat.
4. Network Access bölməsində Render üçün `0.0.0.0/0` əlavə et.
5. Connect string götür:

```text
mongodb+srv://USER:PASSWORD@cluster.mongodb.net/asan_pese?retryWrites=true&w=majority
```

## 2. Render deploy

1. Layihəni GitHub repository kimi push et.
2. Render-də `New Web Service` seç.
3. Repo seç.
4. Root directory: `asan-pese-pwa`
5. Build command:

```bash
npm install
```

6. Start command:

```bash
npm start
```

7. Environment variables:

```text
NODE_ENV=production
JWT_SECRET=uzun-random-secret
ADMIN_USERNAME=admin-ucun-login
ADMIN_PASSWORD=guclu-admin-parol
MONGODB_URI=mongodb+srv://...
MONGODB_DB=asan_pese
```

## 3. İlk giriş

Admin panel:

```text
https://SENIN-APP.onrender.com/admin.html
```

Frontend:

```text
https://SENIN-APP.onrender.com
```

## Vacib limitlər

- Free Render service yatanda ilk açılış gec ola bilər.
- MongoDB Atlas M0 512MB limitlidir.
- Fayl upload sistemi yoxdur. Profil/portfolio üçün URL saxlanılır.
- SMS, WhatsApp, email və payment yoxdur.
