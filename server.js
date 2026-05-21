const express = require('express');
const cors = require('cors');
const jwt = require('jsonwebtoken');
const rateLimit = require('express-rate-limit');
const helmet = require('helmet');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'change-this-secret-before-production';
const DATA_DIR = path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'asan-pese-db.json');
let StateModel = null;

const DEFAULT_CATEGORIES = [
    { _id: 'cat_electric', name: 'electric', nameAz: 'Elektrik', icon: 'bolt', color: '#0A84FF', order: 1, isActive: true },
    { _id: 'cat_plumber', name: 'plumber', nameAz: 'Santexnik', icon: 'plumbing', color: '#16A34A', order: 2, isActive: true },
    { _id: 'cat_barber', name: 'barber', nameAz: 'Bərbər', icon: 'content_cut', color: '#111827', order: 3, isActive: true },
    { _id: 'cat_nails', name: 'nails', nameAz: 'Dırnaq ustası', icon: 'spa', color: '#DB2777', order: 4, isActive: true },
    { _id: 'cat_makeup', name: 'makeup', nameAz: 'Vizajist', icon: 'face_retouching_natural', color: '#9333EA', order: 5, isActive: true },
    { _id: 'cat_car', name: 'car', nameAz: 'Maşın ustası', icon: 'directions_car', color: '#EA580C', order: 6, isActive: true },
    { _id: 'cat_ac', name: 'ac', nameAz: 'Kondisioner ustası', icon: 'ac_unit', color: '#0891B2', order: 7, isActive: true },
    { _id: 'cat_repair', name: 'repair', nameAz: 'Təmir xidməti', icon: 'handyman', color: '#475569', order: 8, isActive: true }
];

function generateId(prefix = 'id') {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}

function now() {
    return new Date().toISOString();
}

function createEmptyDb() {
    return {
        users: [],
        masters: [],
        categories: DEFAULT_CATEGORIES,
        services: [],
        bookings: [],
        reviews: [],
        favorites: [],
        notifications: [],
        pushSubscriptions: []
    };
}

function loadDb() {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    if (!fs.existsSync(DATA_FILE)) {
        const empty = createEmptyDb();
        fs.writeFileSync(DATA_FILE, JSON.stringify(empty, null, 2));
        return empty;
    }
    const data = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    return { ...createEmptyDb(), ...data, categories: data.categories?.length ? data.categories : DEFAULT_CATEGORIES };
}

function saveDb() {
    if (!StateModel) fs.writeFileSync(DATA_FILE, JSON.stringify(db, null, 2));
    if (StateModel) {
        StateModel.updateOne({ _id: 'main' }, { $set: { data: db, updatedAt: now() } }, { upsert: true }).catch(error => {
            console.error('Cloud DB save error:', error.message);
        });
    }
}

const db = loadDb();
const eventClients = new Map();

async function connectCloudDb() {
    if (!process.env.MONGODB_URI) return;
    await mongoose.connect(process.env.MONGODB_URI, { dbName: process.env.MONGODB_DB || 'asan_pese' });
    const stateSchema = new mongoose.Schema({
        _id: String,
        data: Object,
        updatedAt: String
    }, { strict: false, versionKey: false });
    StateModel = mongoose.models.AppState || mongoose.model('AppState', stateSchema, 'app_state');
    const doc = await StateModel.findById('main').lean();
    if (doc?.data) {
        Object.keys(db).forEach(key => delete db[key]);
        Object.assign(db, createEmptyDb(), doc.data);
    } else {
        await StateModel.updateOne({ _id: 'main' }, { $set: { data: db, updatedAt: now() } }, { upsert: true });
    }
    console.log('MongoDB Atlas connected');
}

function safeUser(user) {
    if (!user) return null;
    const { password, ...clean } = user;
    return clean;
}

function normalizePhone(phone = '') {
    return phone.replace(/[^\d+]/g, '').trim();
}

function makeName(firstName, lastName) {
    return [firstName, lastName].filter(Boolean).join(' ').trim();
}

function authToken(user) {
    return jwt.sign({ id: user._id, role: user.role, name: user.name }, JWT_SECRET, { expiresIn: '14d' });
}

function authMiddleware(req, res, next) {
    try {
        const header = req.headers.authorization || '';
        if (!header.startsWith('Bearer ')) return res.status(401).json({ error: 'Giriş tələb olunur' });
        const payload = jwt.verify(header.slice(7), JWT_SECRET);
        const user = db.users.find(item => item._id === payload.id && item.isActive !== false);
        if (!user) return res.status(401).json({ error: 'İstifadəçi tapılmadı' });
        req.user = user;
        next();
    } catch {
        return res.status(401).json({ error: 'Sessiya bitib' });
    }
}

function requireAdmin(req, res, next) {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin icazəsi tələb olunur' });
    next();
}

function requireMaster(req, res, next) {
    if (req.user.role !== 'master') return res.status(403).json({ error: 'Usta girişi tələb olunur' });
    next();
}

function getMasterByUser(userId) {
    return db.masters.find(master => master.userId === userId);
}

function getMasterWithDetails(master) {
    if (!master) return null;
    const user = db.users.find(item => item._id === master.userId);
    const categoriesData = (master.categories || []).map(id => db.categories.find(cat => cat._id === id)).filter(Boolean);
    const servicesData = db.services.filter(service => service.masterId === master._id && service.isActive !== false);
    const reviewsList = db.reviews.filter(review => review.masterId === master._id && review.isVisible !== false);
    return {
        ...master,
        user: user ? safeUser(user) : null,
        categoriesData,
        servicesData,
        reviewsList
    };
}

function enrichBooking(booking) {
    const master = db.masters.find(item => item._id === booking.masterId);
    const service = db.services.find(item => item._id === booking.serviceId);
    const customer = db.users.find(item => item._id === booking.customerId);
    return {
        ...booking,
        masterName: master?.businessName,
        masterPhone: master?.phone,
        customerName: customer?.name,
        customerPhone: customer?.phone,
        serviceName: service?.name,
        servicePrice: service?.price
    };
}

function createNotification(userId, type, title, message, data = {}) {
    const notification = { _id: generateId('notif'), userId, type, title, message, data, isRead: false, createdAt: now() };
    db.notifications.push(notification);
    sendEvent(userId, 'notification', notification);
    return notification;
}

function sendEvent(userId, event, payload) {
    const clients = eventClients.get(userId);
    if (!clients) return;
    const data = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
    clients.forEach(client => client.write(data));
}

function canAccessBooking(user, booking) {
    if (user.role === 'admin') return true;
    if (booking.customerId === user._id) return true;
    const master = getMasterByUser(user._id);
    return master?._id === booking.masterId;
}

function defaultWorkingHours() {
    return {
        monday: { open: '09:00', close: '18:00', closed: false },
        tuesday: { open: '09:00', close: '18:00', closed: false },
        wednesday: { open: '09:00', close: '18:00', closed: false },
        thursday: { open: '09:00', close: '18:00', closed: false },
        friday: { open: '09:00', close: '18:00', closed: false },
        saturday: { open: '10:00', close: '15:00', closed: false },
        sunday: { open: '00:00', close: '00:00', closed: true }
    };
}

async function ensureAdmin() {
    if (db.users.some(user => user.role === 'admin')) return;
    const username = process.env.ADMIN_USERNAME || 'admin';
    const password = process.env.ADMIN_PASSWORD || 'admin123';
    db.users.push({
        _id: generateId('user'),
        name: 'ASAN PEŞƏ Admin',
        firstName: 'ASAN',
        lastName: 'PEŞƏ',
        phone: username,
        username,
        password: await bcrypt.hash(password, 10),
        role: 'admin',
        isActive: true,
        createdAt: now()
    });
    saveDb();
}

app.use(helmet({
    contentSecurityPolicy: {
        directives: {
            defaultSrc: ["'self'"],
            scriptSrc: ["'self'", "'unsafe-inline'"],
            scriptSrcAttr: ["'unsafe-inline'"],
            styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
            fontSrc: ["'self'", 'https://fonts.gstatic.com'],
            imgSrc: ["'self'", 'data:', 'https:'],
            connectSrc: ["'self'"]
        }
    }
}));
app.use(cors({ origin: true, credentials: true }));
app.use(express.json({ limit: '1mb' }));
app.use(express.static(__dirname));

const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 100, standardHeaders: true, legacyHeaders: false });

app.post('/api/auth/register', authLimiter, async (req, res) => {
    try {
        const firstName = String(req.body.firstName || '').trim();
        const lastName = String(req.body.lastName || '').trim();
        const phone = normalizePhone(req.body.phone);
        const password = String(req.body.password || '');
        const city = String(req.body.city || '').trim();
        if (!firstName || !lastName || !phone || password.length < 6) {
            return res.status(400).json({ error: 'Ad, soyad, telefon və minimum 6 simvollu parol tələb olunur' });
        }
        if (db.users.some(user => normalizePhone(user.phone) === phone)) {
            return res.status(400).json({ error: 'Bu telefon artıq qeydiyyatdan keçib' });
        }
        const user = {
            _id: generateId('user'),
            firstName,
            lastName,
            name: makeName(firstName, lastName),
            phone,
            city,
            password: await bcrypt.hash(password, 10),
            role: 'customer',
            isActive: true,
            createdAt: now()
        };
        db.users.push(user);
        saveDb();
        res.status(201).json({ success: true, user: safeUser(user), accessToken: authToken(user) });
    } catch {
        res.status(500).json({ error: 'Qeydiyyat xətası' });
    }
});

app.post('/api/auth/login', authLimiter, async (req, res) => {
    const login = String(req.body.login || req.body.phone || req.body.username || '').trim();
    const password = String(req.body.password || '');
    const user = db.users.find(item => item.username === login || normalizePhone(item.phone) === normalizePhone(login));
    if (!user) return res.status(404).json({ error: 'İstifadəçi tapılmadı' });
    if (user.isActive === false) return res.status(403).json({ error: 'Hesab deaktivdir' });
    const ok = await bcrypt.compare(password, user.password);
    if (!ok) return res.status(401).json({ error: 'Parol yanlışdır' });
    user.lastLoginAt = now();
    saveDb();
    res.json({ success: true, user: safeUser(user), accessToken: authToken(user) });
});

app.get('/api/auth/me', authMiddleware, (req, res) => {
    res.json({ success: true, user: safeUser(req.user), masterProfile: getMasterWithDetails(getMasterByUser(req.user._id)) });
});

app.put('/api/auth/profile', authMiddleware, (req, res) => {
    ['firstName', 'lastName', 'city', 'address'].forEach(field => {
        if (req.body[field] !== undefined) req.user[field] = String(req.body[field]).trim();
    });
    if (req.body.phone) req.user.phone = normalizePhone(req.body.phone);
    req.user.name = makeName(req.user.firstName, req.user.lastName) || req.user.name;
    req.user.updatedAt = now();
    saveDb();
    res.json({ success: true, user: safeUser(req.user) });
});

app.get('/api/categories', (req, res) => {
    const categories = db.categories.filter(cat => cat.isActive !== false).sort((a, b) => (a.order || 0) - (b.order || 0));
    res.json({ success: true, categories });
});

app.get('/api/masters', (req, res) => {
    const { category, search, city, lat, lng } = req.query;
    let masters = db.masters.filter(master => master.status === 'approved' && master.isActive !== false);
    if (category) masters = masters.filter(master => master.categories?.includes(category));
    if (city) masters = masters.filter(master => (master.city || '').toLowerCase() === String(city).toLowerCase());
    if (search) {
        const q = String(search).toLowerCase();
        masters = masters.filter(master =>
            master.businessName.toLowerCase().includes(q) ||
            (master.description || '').toLowerCase().includes(q) ||
            db.services.some(service => service.masterId === master._id && service.name.toLowerCase().includes(q))
        );
    }
    const userLat = Number(lat);
    const userLng = Number(lng);
    const list = masters.map(master => {
        const item = getMasterWithDetails(master);
        if (Number.isFinite(userLat) && Number.isFinite(userLng) && Number.isFinite(master.lat) && Number.isFinite(master.lng)) {
            item.distanceKm = distanceKm(userLat, userLng, master.lat, master.lng);
        }
        return item;
    }).sort((a, b) => (a.distanceKm ?? 9999) - (b.distanceKm ?? 9999) || (b.rating || 0) - (a.rating || 0));
    res.json({ success: true, masters: list });
});

app.get('/api/masters/:id', (req, res) => {
    const master = db.masters.find(item => item._id === req.params.id);
    if (!master || master.status !== 'approved') return res.status(404).json({ error: 'Usta tapılmadı' });
    res.json({ success: true, master: getMasterWithDetails(master) });
});

app.post('/api/masters/apply', async (req, res) => {
    const body = req.body || {};
    const phone = normalizePhone(body.phone);
    const businessName = String(body.businessName || '').trim();
    const categories = Array.isArray(body.categories) ? body.categories : [];
    const services = Array.isArray(body.services) ? body.services : [];
    if (!businessName || !phone || !String(body.city || '').trim() || !String(body.address || '').trim() || !categories.length) {
        return res.status(400).json({ error: 'Biznes adı, telefon, şəhər, ünvan və kateqoriya tələb olunur' });
    }
    if (db.masters.some(master => normalizePhone(master.phone) === phone && master.status !== 'rejected')) {
        return res.status(400).json({ error: 'Bu telefonla usta müraciəti artıq mövcuddur' });
    }
    const master = {
        _id: generateId('master'),
        userId: null,
        businessName,
        phone,
        email: String(body.email || '').trim(),
        city: String(body.city || '').trim(),
        address: String(body.address || '').trim(),
        categories,
        description: String(body.description || '').trim(),
        experienceYears: Number(body.experienceYears || 0),
        whatsapp: String(body.whatsapp || '').trim(),
        portfolio: Array.isArray(body.portfolio) ? body.portfolio : [],
        profileImage: String(body.profileImage || '').trim(),
        lat: Number(body.lat) || null,
        lng: Number(body.lng) || null,
        rating: 0,
        reviewCount: 0,
        completedBookings: 0,
        status: 'pending',
        isVerified: false,
        isActive: true,
        workingHours: defaultWorkingHours(),
        createdAt: now()
    };
    db.masters.push(master);
    services.filter(service => service.name && service.price).forEach(service => {
        db.services.push({
            _id: generateId('svc'),
            masterId: master._id,
            name: String(service.name).trim(),
            price: Number(service.price),
            duration: Number(service.duration || 60),
            isActive: true,
            createdAt: now()
        });
    });
    db.users.filter(user => user.role === 'admin').forEach(admin => {
        createNotification(admin._id, 'master_pending', 'Yeni usta müraciəti', `${businessName} təsdiq gözləyir`, { masterId: master._id });
    });
    saveDb();
    res.status(201).json({ success: true, master: getMasterWithDetails(master) });
});

app.put('/api/masters/profile', authMiddleware, requireMaster, (req, res) => {
    const master = getMasterByUser(req.user._id);
    if (!master) return res.status(404).json({ error: 'Usta profili yoxdur' });
    ['businessName', 'description', 'phone', 'email', 'city', 'address', 'whatsapp', 'profileImage'].forEach(field => {
        if (req.body[field] !== undefined) master[field] = String(req.body[field]).trim();
    });
    if (req.body.experienceYears !== undefined) master.experienceYears = Number(req.body.experienceYears || 0);
    if (Array.isArray(req.body.categories)) master.categories = req.body.categories;
    if (Array.isArray(req.body.portfolio)) master.portfolio = req.body.portfolio;
    if (req.body.lat !== undefined) master.lat = Number(req.body.lat) || null;
    if (req.body.lng !== undefined) master.lng = Number(req.body.lng) || null;
    master.updatedAt = now();
    saveDb();
    res.json({ success: true, master: getMasterWithDetails(master) });
});

app.post('/api/masters/services', authMiddleware, requireMaster, (req, res) => {
    const master = getMasterByUser(req.user._id);
    if (!master) return res.status(404).json({ error: 'Usta profili yoxdur' });
    const name = String(req.body.name || req.body.nameAz || '').trim();
    const price = Number(req.body.price || req.body.basePrice);
    const duration = Number(req.body.duration || 60);
    if (!name || !Number.isFinite(price) || price <= 0) return res.status(400).json({ error: 'Xidmət adı və qiymət tələb olunur' });
    const service = { _id: generateId('svc'), masterId: master._id, name, price, duration, isActive: true, createdAt: now() };
    db.services.push(service);
    saveDb();
    res.status(201).json({ success: true, service });
});

app.delete('/api/masters/services/:id', authMiddleware, requireMaster, (req, res) => {
    const master = getMasterByUser(req.user._id);
    const service = db.services.find(item => item._id === req.params.id && item.masterId === master?._id);
    if (!service) return res.status(404).json({ error: 'Xidmət tapılmadı' });
    service.isActive = false;
    service.updatedAt = now();
    saveDb();
    res.json({ success: true });
});

app.get('/api/masters/slots/:masterId/:date', (req, res) => {
    const master = db.masters.find(item => item._id === req.params.masterId && item.status === 'approved');
    if (!master) return res.status(404).json({ error: 'Usta tapılmadı' });
    const date = String(req.params.date);
    const dayName = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'][new Date(date).getDay()];
    const hours = master.workingHours?.[dayName] || defaultWorkingHours()[dayName];
    if (hours.closed) return res.json({ success: true, slots: [], message: 'Bu gün bağlıdır' });
    const [openH, openM] = hours.open.split(':').map(Number);
    const [closeH, closeM] = hours.close.split(':').map(Number);
    const booked = db.bookings.filter(item => item.masterId === master._id && item.date === date && ['pending', 'confirmed', 'in_progress'].includes(item.status));
    const slots = [];
    for (let t = openH * 60 + openM; t < closeH * 60 + closeM; t += 30) {
        const time = `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
        const available = !booked.some(item => overlaps(t, 30, timeToMinutes(item.startTime), item.duration || 60));
        slots.push({ time, available });
    }
    res.json({ success: true, slots });
});

app.post('/api/bookings', authMiddleware, (req, res) => {
    const master = db.masters.find(item => item._id === req.body.masterId && item.status === 'approved');
    const service = db.services.find(item => item._id === req.body.serviceId && item.masterId === master?._id && item.isActive !== false);
    const date = String(req.body.date || '');
    const startTime = String(req.body.startTime || '');
    if (!master || !service || !date || !startTime) return res.status(400).json({ error: 'Usta, xidmət, tarix və saat seçilməlidir' });
    const start = timeToMinutes(startTime);
    const conflict = db.bookings.some(item => item.masterId === master._id && item.date === date && ['pending', 'confirmed', 'in_progress'].includes(item.status) && overlaps(start, service.duration, timeToMinutes(item.startTime), item.duration || 60));
    if (conflict) return res.status(409).json({ error: 'Bu saat artıq tutulub' });
    const end = start + service.duration;
    const booking = {
        _id: generateId('book'),
        customerId: req.user._id,
        masterId: master._id,
        serviceId: service._id,
        date,
        startTime,
        endTime: minutesToTime(end),
        duration: service.duration,
        price: service.price,
        address: String(req.body.address || '').trim(),
        customerNotes: String(req.body.customerNotes || '').trim(),
        status: 'pending',
        createdAt: now()
    };
    db.bookings.push(booking);
    if (master.userId) createNotification(master.userId, 'booking_new', 'Yeni rezervasiya', `${req.user.name} ${service.name} üçün rezervasiya etdi`, { bookingId: booking._id });
    saveDb();
    res.status(201).json({ success: true, booking: enrichBooking(booking) });
});

app.get('/api/bookings', authMiddleware, (req, res) => {
    let bookings = db.bookings;
    if (req.user.role === 'master') {
        const master = getMasterByUser(req.user._id);
        bookings = master ? bookings.filter(item => item.masterId === master._id) : [];
    } else if (req.user.role !== 'admin') {
        bookings = bookings.filter(item => item.customerId === req.user._id);
    }
    if (req.query.status && req.query.status !== 'all') bookings = bookings.filter(item => item.status === req.query.status);
    res.json({ success: true, bookings: bookings.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).map(enrichBooking) });
});

app.patch('/api/bookings/:id/status', authMiddleware, (req, res) => {
    const booking = db.bookings.find(item => item._id === req.params.id);
    if (!booking) return res.status(404).json({ error: 'Rezervasiya tapılmadı' });
    if (!canAccessBooking(req.user, booking)) return res.status(403).json({ error: 'İcazə yoxdur' });
    const nextStatus = String(req.body.status || '');
    if (!['pending', 'confirmed', 'in_progress', 'completed', 'cancelled'].includes(nextStatus)) {
        return res.status(400).json({ error: 'Yanlış status' });
    }
    booking.status = nextStatus;
    booking.updatedAt = now();
    if (req.body.cancellationReason) booking.cancellationReason = String(req.body.cancellationReason).trim();
    const master = db.masters.find(item => item._id === booking.masterId);
    if (nextStatus === 'completed' && master) master.completedBookings = (master.completedBookings || 0) + 1;
    const notifyUserId = req.user._id === booking.customerId ? master?.userId : booking.customerId;
    if (notifyUserId) createNotification(notifyUserId, 'booking_status', 'Rezervasiya yeniləndi', `Status: ${statusAz(nextStatus)}`, { bookingId: booking._id, status: nextStatus });
    saveDb();
    res.json({ success: true, booking: enrichBooking(booking) });
});

app.post('/api/reviews', authMiddleware, (req, res) => {
    const booking = db.bookings.find(item => item._id === req.body.bookingId && item.customerId === req.user._id && item.status === 'completed');
    if (!booking) return res.status(400).json({ error: 'Yalnız tamamlanmış rezervasiya qiymətləndirilə bilər' });
    if (db.reviews.some(item => item.bookingId === booking._id)) return res.status(400).json({ error: 'Bu rezervasiya artıq qiymətləndirilib' });
    const rating = Number(req.body.rating);
    if (rating < 1 || rating > 5) return res.status(400).json({ error: 'Reytinq 1-5 arası olmalıdır' });
    const review = {
        _id: generateId('rev'),
        bookingId: booking._id,
        masterId: booking.masterId,
        customerId: req.user._id,
        customerName: req.user.name,
        rating,
        comment: String(req.body.comment || '').trim(),
        isVisible: true,
        createdAt: now()
    };
    db.reviews.push(review);
    booking.reviewId = review._id;
    const masterReviews = db.reviews.filter(item => item.masterId === booking.masterId && item.isVisible !== false);
    const master = db.masters.find(item => item._id === booking.masterId);
    if (master) {
        master.reviewCount = masterReviews.length;
        master.rating = Number((masterReviews.reduce((sum, item) => sum + item.rating, 0) / masterReviews.length).toFixed(1));
    }
    saveDb();
    res.status(201).json({ success: true, review });
});

app.get('/api/favorites', authMiddleware, (req, res) => {
    const favorites = db.favorites.filter(item => item.userId === req.user._id).map(item => ({ ...item, master: getMasterWithDetails(db.masters.find(master => master._id === item.masterId)) })).filter(item => item.master);
    res.json({ success: true, favorites });
});

app.post('/api/favorites', authMiddleware, (req, res) => {
    const masterId = String(req.body.masterId || '');
    const index = db.favorites.findIndex(item => item.userId === req.user._id && item.masterId === masterId);
    if (index >= 0) {
        db.favorites.splice(index, 1);
        saveDb();
        return res.json({ success: true, action: 'removed' });
    }
    db.favorites.push({ _id: generateId('fav'), userId: req.user._id, masterId, createdAt: now() });
    saveDb();
    res.json({ success: true, action: 'added' });
});

app.get('/api/notifications', authMiddleware, (req, res) => {
    const notifications = db.notifications.filter(item => item.userId === req.user._id).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    res.json({ success: true, notifications });
});

app.get('/api/events', (req, res) => {
    try {
        const token = String(req.query.token || '');
        const payload = jwt.verify(token, JWT_SECRET);
        const user = db.users.find(item => item._id === payload.id && item.isActive !== false);
        if (!user) return res.status(401).end();
        res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache, no-transform',
            Connection: 'keep-alive',
            'X-Accel-Buffering': 'no'
        });
        res.write(`event: ready\ndata: ${JSON.stringify({ ok: true })}\n\n`);
        if (!eventClients.has(user._id)) eventClients.set(user._id, new Set());
        eventClients.get(user._id).add(res);
        req.on('close', () => {
            const clients = eventClients.get(user._id);
            if (clients) {
                clients.delete(res);
                if (!clients.size) eventClients.delete(user._id);
            }
        });
    } catch {
        res.status(401).end();
    }
});

app.patch('/api/notifications/:id/read', authMiddleware, (req, res) => {
    const notification = db.notifications.find(item => item._id === req.params.id && item.userId === req.user._id);
    if (notification) notification.isRead = true;
    saveDb();
    res.json({ success: true });
});

app.patch('/api/notifications/read-all', authMiddleware, (req, res) => {
    db.notifications.filter(item => item.userId === req.user._id).forEach(item => { item.isRead = true; });
    saveDb();
    res.json({ success: true });
});

app.post('/api/push/subscribe', authMiddleware, (req, res) => {
    const endpoint = req.body?.endpoint || `${req.user._id}:local-notification`;
    const existing = db.pushSubscriptions.find(item => item.userId === req.user._id && item.endpoint === endpoint);
    if (!existing) db.pushSubscriptions.push({ _id: generateId('push'), userId: req.user._id, endpoint, createdAt: now() });
    saveDb();
    res.json({ success: true });
});

app.get('/api/stats/master', authMiddleware, requireMaster, (req, res) => {
    const master = getMasterByUser(req.user._id);
    const bookings = master ? db.bookings.filter(item => item.masterId === master._id) : [];
    const today = new Date().toISOString().slice(0, 10);
    const month = today.slice(0, 7);
    res.json({ success: true, stats: {
        todayBookings: bookings.filter(item => item.date === today).length,
        monthBookings: bookings.filter(item => item.date?.startsWith(month)).length,
        pendingBookings: bookings.filter(item => item.status === 'pending').length,
        completedBookings: master?.completedBookings || 0,
        rating: master?.rating || 0,
        reviewCount: master?.reviewCount || 0
    } });
});

app.get('/api/admin/summary', authMiddleware, requireAdmin, (req, res) => {
    res.json({ success: true, summary: {
        users: db.users.filter(item => item.role === 'customer').length,
        mastersPending: db.masters.filter(item => item.status === 'pending').length,
        mastersApproved: db.masters.filter(item => item.status === 'approved').length,
        bookings: db.bookings.length,
        categories: db.categories.length
    } });
});

app.get('/api/admin/masters', authMiddleware, requireAdmin, (req, res) => {
    const status = req.query.status;
    let masters = db.masters;
    if (status && status !== 'all') masters = masters.filter(item => item.status === status);
    res.json({ success: true, masters: masters.map(getMasterWithDetails).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)) });
});

app.patch('/api/admin/masters/:id/approve', authMiddleware, requireAdmin, async (req, res) => {
    const master = db.masters.find(item => item._id === req.params.id);
    if (!master) return res.status(404).json({ error: 'Usta tapılmadı' });
    const username = String(req.body.username || normalizePhone(master.phone)).trim();
    const password = String(req.body.password || '').trim();
    if (!username || password.length < 6) return res.status(400).json({ error: 'Username və minimum 6 simvollu parol tələb olunur' });
    let user = master.userId ? db.users.find(item => item._id === master.userId) : null;
    if (!user) {
        if (db.users.some(item => item.username === username || normalizePhone(item.phone) === normalizePhone(master.phone))) {
            return res.status(400).json({ error: 'Bu username/telefon artıq istifadə olunur' });
        }
        user = {
            _id: generateId('user'),
            name: master.businessName,
            firstName: master.businessName,
            lastName: '',
            phone: master.phone,
            email: master.email,
            username,
            password: await bcrypt.hash(password, 10),
            role: 'master',
            isActive: true,
            createdAt: now()
        };
        db.users.push(user);
        master.userId = user._id;
    } else {
        user.username = username;
        user.password = await bcrypt.hash(password, 10);
        user.role = 'master';
        user.isActive = true;
    }
    master.status = 'approved';
    master.isVerified = true;
    master.approvedAt = now();
    master.approvedBy = req.user._id;
    saveDb();
    res.json({ success: true, master: getMasterWithDetails(master), credentials: { username, password } });
});

app.patch('/api/admin/masters/:id/reject', authMiddleware, requireAdmin, (req, res) => {
    const master = db.masters.find(item => item._id === req.params.id);
    if (!master) return res.status(404).json({ error: 'Usta tapılmadı' });
    master.status = 'rejected';
    master.rejectionReason = String(req.body.reason || '').trim();
    master.rejectedAt = now();
    saveDb();
    res.json({ success: true, master: getMasterWithDetails(master) });
});

app.get('/api/admin/users', authMiddleware, requireAdmin, (req, res) => {
    res.json({ success: true, users: db.users.map(safeUser).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)) });
});

app.get('/api/admin/bookings', authMiddleware, requireAdmin, (req, res) => {
    res.json({ success: true, bookings: db.bookings.map(enrichBooking).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)) });
});

app.post('/api/admin/categories', authMiddleware, requireAdmin, (req, res) => {
    const nameAz = String(req.body.nameAz || '').trim();
    if (!nameAz) return res.status(400).json({ error: 'Kateqoriya adı tələb olunur' });
    const category = {
        _id: generateId('cat'),
        name: String(req.body.name || nameAz).trim().toLowerCase().replace(/\s+/g, '-'),
        nameAz,
        icon: String(req.body.icon || 'work').trim(),
        color: String(req.body.color || '#0A84FF').trim(),
        order: Number(req.body.order || db.categories.length + 1),
        isActive: true,
        createdAt: now()
    };
    db.categories.push(category);
    saveDb();
    res.status(201).json({ success: true, category });
});

app.patch('/api/admin/categories/:id', authMiddleware, requireAdmin, (req, res) => {
    const category = db.categories.find(item => item._id === req.params.id);
    if (!category) return res.status(404).json({ error: 'Kateqoriya tapılmadı' });
    ['nameAz', 'icon', 'color'].forEach(field => {
        if (req.body[field] !== undefined) category[field] = String(req.body[field]).trim();
    });
    if (req.body.isActive !== undefined) category.isActive = Boolean(req.body.isActive);
    if (req.body.order !== undefined) category.order = Number(req.body.order);
    saveDb();
    res.json({ success: true, category });
});

app.get('/api/health', (req, res) => {
    res.json({ status: 'OK', mode: 'production-mvp', cleanStart: true, timestamp: now() });
});

function timeToMinutes(time) {
    const [h, m] = String(time || '00:00').split(':').map(Number);
    return h * 60 + m;
}

function minutesToTime(minutes) {
    return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

function overlaps(aStart, aDuration, bStart, bDuration) {
    return aStart < bStart + bDuration && bStart < aStart + aDuration;
}

function statusAz(status) {
    return ({ pending: 'Gözləyir', confirmed: 'Təsdiqləndi', in_progress: 'İcra olunur', completed: 'Tamamlandı', cancelled: 'Ləğv edildi' })[status] || status;
}

function distanceKm(lat1, lng1, lat2, lng2) {
    const r = 6371;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
    return Number((2 * r * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))).toFixed(1));
}

function toRad(value) {
    return value * Math.PI / 180;
}

app.use((error, req, res, next) => {
    console.error(error);
    res.status(500).json({ error: 'Server xətası' });
});

connectCloudDb().then(ensureAdmin).then(() => {
    app.listen(PORT, () => {
        console.log(`ASAN PEŞƏ production MVP: http://localhost:${PORT}`);
        console.log(`Admin panel: http://localhost:${PORT}/admin.html`);
    });
}).catch(error => {
    console.error('Startup error:', error);
    process.exit(1);
});

module.exports = app;
