// Toàn bộ phần SQL nằm ở file này (SQLite, dùng module có sẵn của Node: node:sqlite)
const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const fs = require('fs');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const IMAGES_DIR = path.join(DATA_DIR, 'images');
fs.mkdirSync(IMAGES_DIR, { recursive: true });

const db = new DatabaseSync(path.join(DATA_DIR, 'thuexe.db'));

db.exec(`
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS cars (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  name          TEXT    NOT NULL,
  brand         TEXT    NOT NULL DEFAULT '',
  seats         INTEGER NOT NULL DEFAULT 4,
  transmission  TEXT    NOT NULL DEFAULT 'Số tự động',
  fuel          TEXT    NOT NULL DEFAULT 'Xăng',
  price_per_day INTEGER NOT NULL DEFAULT 0,
  description   TEXT    NOT NULL DEFAULT '',
  open_time     TEXT    NOT NULL DEFAULT '06:00',
  close_time    TEXT    NOT NULL DEFAULT '21:00',
  active        INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS car_images (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  car_id     INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
  filename   TEXT    NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS bookings (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  car_id        INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
  customer_name TEXT    NOT NULL,
  phone         TEXT    NOT NULL,
  note          TEXT    NOT NULL DEFAULT '',
  start_date    TEXT    NOT NULL,           -- YYYY-MM-DD, tính cả ngày này
  end_date      TEXT    NOT NULL,           -- YYYY-MM-DD, tính cả ngày này
  start_time    TEXT    NOT NULL DEFAULT '06:00',
  end_time      TEXT    NOT NULL DEFAULT '21:00',
  total_price   INTEGER NOT NULL,
  status        TEXT    NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending','confirmed','cancelled')),
  created_at    TEXT    NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE INDEX IF NOT EXISTS idx_bookings_car ON bookings(car_id, start_date, end_date);
`);

function ensureColumn(table, column, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!columns.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

ensureColumn('cars', 'open_time', "TEXT NOT NULL DEFAULT '06:00'");
ensureColumn('cars', 'close_time', "TEXT NOT NULL DEFAULT '21:00'");
ensureColumn('bookings', 'start_time', "TEXT NOT NULL DEFAULT '06:00'");
ensureColumn('bookings', 'end_time', "TEXT NOT NULL DEFAULT '21:00'");
db.exec(`
CREATE TABLE IF NOT EXISTS availability_blocks (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  car_id     INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
  start_date TEXT    NOT NULL,
  start_time TEXT    NOT NULL,
  end_date   TEXT    NOT NULL,
  end_time   TEXT    NOT NULL,
  reason     TEXT    NOT NULL DEFAULT '',
  created_at TEXT    NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_blocks_car ON availability_blocks(car_id, start_date, end_date);
`);

// ---------- tiện ích ----------
const fail = (status, message) => Object.assign(new Error(message), { status });

const pad = (n) => String(n).padStart(2, '0');
const validTime = (s) => typeof s === 'string' && /^(?:[01]\d|2[0-3]):00$/.test(s);
function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function validDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const t = new Date(y, m - 1, d);
  return t.getFullYear() === y && t.getMonth() === m - 1 && t.getDate() === d;
}
function daysInclusive(a, b) {
  return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5) + 1;
}
function validateHours(open, close) {
  if (!validTime(open) || !validTime(close) || open >= close) {
    throw fail(400, 'Giờ hoạt động không hợp lệ (chọn giờ nguyên, giờ đóng phải sau giờ mở)');
  }
}
function validateInterval(car, start, startTime, end, endTime) {
  if (!validDate(start) || !validDate(end) || !validTime(startTime) || !validTime(endTime)) {
    throw fail(400, 'Ngày hoặc giờ không hợp lệ');
  }
  if (start < todayISO()) throw fail(400, 'Không thể đặt ngày đã qua');
  if (startTime < car.open_time || startTime >= car.close_time ||
      endTime < car.open_time || endTime > car.close_time) {
    throw fail(400, 'Giờ nhận và trả phải nằm trong giờ hoạt động của xe');
  }
  const startStamp = `${start} ${startTime}`;
  const endStamp = `${end} ${endTime}`;
  if (endStamp <= startStamp) throw fail(400, 'Giờ trả phải sau giờ nhận');
  return { startStamp, endStamp };
}

// ---------- xe ----------
function cleanCar(data) {
  const name = String(data.name ?? '').trim();
  if (!name) throw fail(400, 'Tên xe không được để trống');
  const seats = parseInt(data.seats, 10);
  const price = parseInt(data.price_per_day, 10);
  if (!(seats >= 1 && seats <= 50)) throw fail(400, 'Số chỗ không hợp lệ');
  if (!(price >= 0)) throw fail(400, 'Giá thuê không hợp lệ');
  const open_time = data.open_time || '06:00';
  const close_time = data.close_time || '21:00';
  validateHours(open_time, close_time);
  return {
    name,
    brand: String(data.brand ?? '').trim(),
    seats,
    transmission: String(data.transmission ?? '').trim() || 'Số tự động',
    fuel: String(data.fuel ?? '').trim() || 'Xăng',
    price_per_day: price,
    description: String(data.description ?? '').trim(),
    open_time,
    close_time,
    active: data.active === false || data.active === 0 ? 0 : 1,
  };
}

function withImages(cars) {
  const imgs = db.prepare('SELECT id, car_id, filename FROM car_images ORDER BY sort_order, id').all();
  return cars.map((c) => {
    const images = imgs.filter((i) => i.car_id === c.id).map((i) => ({ id: i.id, filename: i.filename }));
    return { ...c, active: !!c.active, images, cover: images[0]?.filename ?? null };
  });
}

function listCars({ includeInactive = false } = {}) {
  const rows = db
    .prepare(`SELECT * FROM cars ${includeInactive ? '' : 'WHERE active = 1'} ORDER BY id`)
    .all()
    .map((r) => ({ ...r }));
  const today = todayISO();
  const busy = new Set(
    db
      .prepare(`SELECT DISTINCT car_id FROM bookings
                WHERE status != 'cancelled' AND start_date <= ? AND end_date >= ?`)
      .all(today, today)
      .map((r) => r.car_id)
  );
  db.prepare(`SELECT DISTINCT car_id FROM availability_blocks
              WHERE start_date <= ? AND end_date >= ?`)
    .all(today, today)
    .forEach((r) => busy.add(r.car_id));
  return withImages(rows).map((c) => ({ ...c, available_today: !busy.has(c.id) }));
}

function getCar(id) {
  const row = db.prepare('SELECT * FROM cars WHERE id = ?').get(id);
  return row ? withImages([{ ...row }])[0] : null;
}

function createCar(data) {
  const c = cleanCar(data);
  const r = db
    .prepare(`INSERT INTO cars (name, brand, seats, transmission, fuel, price_per_day, description, open_time, close_time, active)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(c.name, c.brand, c.seats, c.transmission, c.fuel, c.price_per_day, c.description, c.open_time, c.close_time, c.active);
  return getCar(Number(r.lastInsertRowid));
}

function updateCar(id, data) {
  const existing = getCar(id);
  if (!existing) throw fail(404, 'Không tìm thấy xe');
  const c = cleanCar({ ...data, open_time: data.open_time ?? existing.open_time, close_time: data.close_time ?? existing.close_time });
  const intervals = db.prepare(`SELECT start_time, end_time FROM bookings
                                WHERE car_id = ? AND status != 'cancelled' AND end_date >= ?
                                UNION ALL
                                SELECT start_time, end_time FROM availability_blocks WHERE car_id = ? AND end_date >= ?`)
    .all(id, todayISO(), id, todayISO());
  if (intervals.some((r) => r.start_time < c.open_time || r.end_time > c.close_time)) {
    throw fail(409, 'Không thể đổi giờ hoạt động vì đang có đơn hoặc khoảng chặn nằm ngoài giờ mới');
  }
  db.prepare(`UPDATE cars SET name=?, brand=?, seats=?, transmission=?, fuel=?,
              price_per_day=?, description=?, open_time=?, close_time=?, active=? WHERE id=?`)
    .run(c.name, c.brand, c.seats, c.transmission, c.fuel, c.price_per_day, c.description, c.open_time, c.close_time, c.active, id);
  return getCar(id);
}

function updateCarHours(id, open, close) {
  const car = getCar(id);
  if (!car) throw fail(404, 'Không tìm thấy xe');
  validateHours(open, close);
  const intervals = db.prepare(`SELECT start_time, end_time FROM bookings
                                WHERE car_id = ? AND status != 'cancelled' AND end_date >= ?
                                UNION ALL
                                SELECT start_time, end_time FROM availability_blocks WHERE car_id = ? AND end_date >= ?`)
    .all(id, todayISO(), id, todayISO());
  if (intervals.some((r) => r.start_time < open || r.end_time > close)) {
    throw fail(409, 'Không thể đổi giờ hoạt động vì đang có đơn hoặc khoảng chặn nằm ngoài giờ mới');
  }
  db.prepare('UPDATE cars SET open_time = ?, close_time = ? WHERE id = ?').run(open, close, id);
  return getCar(id);
}

// trả về danh sách tên file ảnh để server xóa file trên đĩa
function deleteCar(id) {
  const files = db.prepare('SELECT filename FROM car_images WHERE car_id = ?').all(id).map((r) => r.filename);
  db.prepare('DELETE FROM cars WHERE id = ?').run(id);
  return files;
}

function addImage(carId, filename) {
  if (!getCar(carId)) throw fail(404, 'Không tìm thấy xe');
  const next = db.prepare('SELECT COALESCE(MAX(sort_order), 0) + 1 AS n FROM car_images WHERE car_id = ?').get(carId).n;
  db.prepare('INSERT INTO car_images (car_id, filename, sort_order) VALUES (?, ?, ?)').run(carId, filename, next);
  return getCar(carId);
}

function deleteImage(id) {
  const row = db.prepare('SELECT filename FROM car_images WHERE id = ?').get(id);
  if (!row) throw fail(404, 'Không tìm thấy ảnh');
  db.prepare('DELETE FROM car_images WHERE id = ?').run(id);
  return row.filename;
}

// ---------- đặt xe ----------
// Chỉ trả ngày, không trả tên/SĐT khách (trang công khai dùng)
function bookedRanges(carId) {
  return db
    .prepare(`SELECT start_date AS start, end_date AS end, start_time, end_time FROM bookings
              WHERE car_id = ? AND status != 'cancelled' AND end_date >= ?
              ORDER BY start_date`)
    .all(carId, todayISO())
    .map((r) => ({ ...r }));
}

function blockedRanges(carId) {
  return db
    .prepare(`SELECT start_date AS start, end_date AS end, start_time, end_time FROM availability_blocks
              WHERE car_id = ? AND end_date >= ? ORDER BY start_date`)
    .all(carId, todayISO())
    .map((r) => ({ ...r }));
}

const BOOKING_CLASH_SQL = `SELECT 1 FROM bookings
  WHERE car_id = ? AND status != 'cancelled' AND id != ?
    AND (start_date || ' ' || start_time) < ? AND (end_date || ' ' || end_time) > ?`;
const BLOCK_CLASH_SQL = `SELECT 1 FROM availability_blocks
  WHERE car_id = ?
    AND (start_date || ' ' || start_time) < ? AND (end_date || ' ' || end_time) > ?`;

function hasBookingConflict(carId, id, startStamp, endStamp) {
  return db.prepare(BOOKING_CLASH_SQL).get(carId, id, endStamp, startStamp);
}
function hasBlockConflict(carId, startStamp, endStamp) {
  return db.prepare(BLOCK_CLASH_SQL).get(carId, endStamp, startStamp);
}

function createBooking(carId, b) {
  const car = getCar(carId);
  if (!car || !car.active) throw fail(404, 'Không tìm thấy xe');

  const name = String(b.customer_name ?? '').trim();
  const phone = String(b.phone ?? '').replace(/[\s.\-]/g, '');
  const note = String(b.note ?? '').trim().slice(0, 500);
  if (name.length < 2) throw fail(400, 'Vui lòng nhập họ tên');
  if (!/^(\+?84|0)\d{8,10}$/.test(phone)) throw fail(400, 'Số điện thoại không hợp lệ');

  const { start_date: start, start_time: startTime, end_date: end, end_time: endTime } = b;
  const { startStamp, endStamp } = validateInterval(car, start, startTime, end, endTime);
  if (start === todayISO()) {
    const now = new Date();
    const currentTime = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
    if (`${start} ${startTime}` <= `${todayISO()} ${currentTime}`) throw fail(400, 'Không thể đặt giờ đã qua');
  }
  const days = daysInclusive(start, end);
  if (days > 60) throw fail(400, 'Mỗi đơn tối đa 60 ngày');

  const total = days * car.price_per_day;

  // SQLite chạy tuần tự, BEGIN IMMEDIATE khóa ghi nên 2 người không thể đặt trùng cùng lúc
  db.exec('BEGIN IMMEDIATE');
  try {
    if (hasBookingConflict(carId, 0, startStamp, endStamp) || hasBlockConflict(carId, startStamp, endStamp)) {
      throw fail(409, 'Xe đã có lịch trong khung giờ này');
    }
    const r = db
      .prepare(`INSERT INTO bookings (car_id, customer_name, phone, note, start_date, start_time, end_date, end_time, total_price)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(carId, name, phone, note, start, startTime, end, endTime, total);
    db.exec('COMMIT');
    return { id: Number(r.lastInsertRowid), days, total_price: total, status: 'pending' };
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

function listBlocks(carId) {
  if (!getCar(carId)) throw fail(404, 'Không tìm thấy xe');
  return db.prepare(`SELECT * FROM availability_blocks WHERE car_id = ? ORDER BY start_date, start_time`)
    .all(carId).map((r) => ({ ...r }));
}

function createBlock(carId, b) {
  const car = getCar(carId);
  if (!car) throw fail(404, 'Không tìm thấy xe');
  const { start_date: start, start_time: startTime, end_date: end, end_time: endTime } = b;
  const { startStamp, endStamp } = validateInterval(car, start, startTime, end, endTime);
  if (daysInclusive(start, end) > 60) throw fail(400, 'Mỗi khoảng chặn tối đa 60 ngày');
  const reason = String(b.reason ?? '').trim().slice(0, 200);
  if (!reason) throw fail(400, 'Vui lòng nhập lý do chặn lịch');
  if (hasBookingConflict(carId, 0, startStamp, endStamp)) {
    throw fail(409, 'Không thể chặn giờ đang có đơn đặt');
  }
  if (hasBlockConflict(carId, startStamp, endStamp)) {
    throw fail(409, 'Khoảng thời gian này đã bị chặn');
  }
  const result = db.prepare(`INSERT INTO availability_blocks
    (car_id, start_date, start_time, end_date, end_time, reason) VALUES (?, ?, ?, ?, ?, ?)`)
    .run(carId, start, startTime, end, endTime, reason);
  return db.prepare('SELECT * FROM availability_blocks WHERE id = ?').get(Number(result.lastInsertRowid));
}

function deleteBlock(id) {
  const result = db.prepare('DELETE FROM availability_blocks WHERE id = ?').run(id);
  if (!result.changes) throw fail(404, 'Không tìm thấy khoảng chặn');
}

function listBookings() {
  return db
    .prepare(`SELECT b.*, c.name AS car_name FROM bookings b
              JOIN cars c ON c.id = b.car_id
              ORDER BY b.created_at DESC, b.id DESC`)
    .all()
    .map((r) => ({ ...r }));
}

function setBookingStatus(id, status) {
  if (!['pending', 'confirmed', 'cancelled'].includes(status)) throw fail(400, 'Trạng thái không hợp lệ');
  const b = db.prepare('SELECT * FROM bookings WHERE id = ?').get(id);
  if (!b) throw fail(404, 'Không tìm thấy đơn');
  if (status !== 'cancelled') {
    const car = getCar(b.car_id);
    if (b.start_time < car.open_time || b.end_time > car.close_time) {
      throw fail(409, 'Không thể khôi phục: giờ đặt nằm ngoài giờ hoạt động hiện tại');
    }
    if (hasBookingConflict(
      b.car_id, id, `${b.start_date} ${b.start_time}`, `${b.end_date} ${b.end_time}`
    )) {
      throw fail(409, 'Không thể khôi phục: ngày này đã có đơn khác');
    }
    if (hasBlockConflict(
      b.car_id, `${b.start_date} ${b.start_time}`, `${b.end_date} ${b.end_time}`
    )) {
      throw fail(409, 'Không thể khôi phục: giờ này đang bị chặn');
    }
  }
  db.prepare('UPDATE bookings SET status = ? WHERE id = ?').run(status, id);
}

function deleteBooking(id) {
  db.prepare('DELETE FROM bookings WHERE id = ?').run(id);
}

// ---------- dữ liệu mẫu (chỉ chạy khi bảng cars còn trống) ----------
if (db.prepare('SELECT COUNT(*) AS n FROM cars').get().n === 0) {
  createCar({ name: 'Toyota Vios 2022', brand: 'Toyota', seats: 5, transmission: 'Số tự động', fuel: 'Xăng', price_per_day: 700000, description: 'Xe sedan gọn gàng, tiết kiệm xăng, phù hợp đi trong thành phố và đi tỉnh.' });
  createCar({ name: 'Mazda CX-5 2021', brand: 'Mazda', seats: 5, transmission: 'Số tự động', fuel: 'Xăng', price_per_day: 1100000, description: 'SUV 5 chỗ êm ái, nhiều tiện nghi, phù hợp gia đình đi xa.' });
  createCar({ name: 'Kia Carnival 2022', brand: 'Kia', seats: 7, transmission: 'Số tự động', fuel: 'Dầu', price_per_day: 1500000, description: 'Xe 7 chỗ rộng rãi cho nhóm đông người, cốp lớn.' });
}

module.exports = {
  IMAGES_DIR, fail, todayISO,
  listCars, getCar, createCar, updateCar, updateCarHours, deleteCar, addImage, deleteImage,
  bookedRanges, blockedRanges, createBooking, listBookings, setBookingStatus, deleteBooking,
  listBlocks, createBlock, deleteBlock,
};
