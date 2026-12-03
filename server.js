const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const q = require('./db');

const PORT = process.env.PORT || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin123'; // ĐỔI mật khẩu này khi dùng thật

const app = express();
app.use(express.json({ limit: '15mb' }));
app.use('/images', express.static(q.IMAGES_DIR, { maxAge: '7d' }));
app.use(express.static(path.join(__dirname, 'public')));

// ---------- đăng nhập admin ----------
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest();
const tokens = new Map(); // token -> hạn dùng
const attempts = new Map(); // ip -> { n, reset }

app.post('/api/admin/login', (req, res) => {
  const ip = req.ip;
  const a = attempts.get(ip);
  if (a && a.n >= 10 && Date.now() < a.reset) {
    return res.status(429).json({ error: 'Thử sai quá nhiều lần, vui lòng đợi 15 phút' });
  }
  if (!crypto.timingSafeEqual(sha(req.body.password), sha(ADMIN_PASSWORD))) {
    const cur = a && Date.now() < a.reset ? a : { n: 0, reset: Date.now() + 15 * 60 * 1000 };
    cur.n++;
    attempts.set(ip, cur);
    return res.status(401).json({ error: 'Sai mật khẩu' });
  }
  attempts.delete(ip);
  const token = crypto.randomBytes(24).toString('hex');
  tokens.set(token, Date.now() + 12 * 3600 * 1000);
  res.json({ token });
});

function requireAdmin(req, res, next) {
  const token = (req.headers.authorization || '').replace('Bearer ', '');
  const exp = tokens.get(token);
  if (!exp || exp < Date.now()) return res.status(401).json({ error: 'Cần đăng nhập admin' });
  next();
}

// ---------- API công khai ----------
app.get('/api/cars', (req, res) => res.json(q.listCars()));

app.get('/api/cars/:id', (req, res) => {
  const car = q.getCar(Number(req.params.id));
  if (!car || !car.active) return res.status(404).json({ error: 'Không tìm thấy xe' });
  res.json({ ...car, booked: q.bookedRanges(car.id), blocked: q.blockedRanges(car.id) });
});

app.post('/api/cars/:id/bookings', (req, res) => {
  res.status(201).json(q.createBooking(Number(req.params.id), req.body));
});

// ---------- API admin ----------
const admin = express.Router();
admin.use(requireAdmin);

admin.get('/cars', (req, res) => res.json(q.listCars({ includeInactive: true })));
admin.post('/cars', (req, res) => res.status(201).json(q.createCar(req.body)));
admin.put('/cars/:id', (req, res) => res.json(q.updateCar(Number(req.params.id), req.body)));
admin.put('/cars/:id/hours', (req, res) =>
  res.json(q.updateCarHours(Number(req.params.id), req.body.open_time, req.body.close_time)));
admin.get('/cars/:id/blocks', (req, res) => res.json(q.listBlocks(Number(req.params.id))));
admin.post('/cars/:id/blocks', (req, res) =>
  res.status(201).json(q.createBlock(Number(req.params.id), req.body)));
admin.delete('/blocks/:id', (req, res) => {
  q.deleteBlock(Number(req.params.id));
  res.json({ ok: true });
});
admin.delete('/cars/:id', (req, res) => {
  q.deleteCar(Number(req.params.id)).forEach(removeFile);
  res.json({ ok: true });
});

admin.post('/cars/:id/images', (req, res) => {
  const m = /^data:image\/(png|jpe?g|webp|gif);base64,([A-Za-z0-9+/=]+)$/.exec(req.body.data || '');
  if (!m) throw q.fail(400, 'Ảnh không hợp lệ (chỉ nhận png, jpg, webp, gif)');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 10 * 1024 * 1024) throw q.fail(400, 'Ảnh quá lớn (tối đa 10MB)');
  const filename = crypto.randomBytes(8).toString('hex') + '.' + (m[1] === 'jpeg' ? 'jpg' : m[1]);
  fs.writeFileSync(path.join(q.IMAGES_DIR, filename), buf);
  res.status(201).json(q.addImage(Number(req.params.id), filename));
});
admin.delete('/images/:id', (req, res) => {
  removeFile(q.deleteImage(Number(req.params.id)));
  res.json({ ok: true });
});

admin.get('/bookings', (req, res) => res.json(q.listBookings()));
admin.patch('/bookings/:id', (req, res) => {
  q.setBookingStatus(Number(req.params.id), req.body.status);
  res.json({ ok: true });
});
admin.delete('/bookings/:id', (req, res) => {
  q.deleteBooking(Number(req.params.id));
  res.json({ ok: true });
});
app.use('/api/admin', admin);

function removeFile(name) {
  fs.rm(path.join(q.IMAGES_DIR, path.basename(name)), { force: true }, () => {});
}

// ---------- xử lý lỗi ----------
app.use('/api', (req, res) => res.status(404).json({ error: 'Không có API này' }));
app.use((err, req, res, next) => {
  if (!err.status) console.error(err);
  res.status(err.status || 500).json({ error: err.status ? err.message : 'Lỗi máy chủ' });
});

app.listen(PORT, () => {
  console.log(`Web thuê xe chạy tại http://localhost:${PORT}`);
  console.log(`Trang admin: http://localhost:${PORT}/admin.html  (mật khẩu: ${ADMIN_PASSWORD})`);
});
