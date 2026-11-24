const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const { Pool } = require('pg');
const session = require('express-session');
const bcrypt = require('bcrypt');
const nodemailer = require('nodemailer');

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.use(session({
  secret: process.env.SESSION_SECRET || 'psafe-admin-secret-2025',
  resave: false,
  saveUninitialized: false,
  cookie: { maxAge: 24 * 60 * 60 * 1000 }
}));

const ADMIN_USER = process.env.ADMIN_USER || 'admin';
const ADMIN_PASS = process.env.ADMIN_PASS || 'psafe123';

const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });

const pool = new Pool({
  connectionString: process.env.DATABASE_URL || 'postgresql://postgres:your_password@localhost:5432/psafe',
  ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : false
});

// ==================== AFRICA'S TALKING ====================
const AT_USERNAME = 'sandbox';
const AT_API_KEY = 'atsk_ccedc0b41a9995f05f38f7365463f5e4946c8c4584ddf876a6c149c9548dc931d029467a';

const africastalking = require('africastalking')({
  apiKey: AT_API_KEY,
  username: AT_USERNAME
});
const sms = africastalking.SMS;

// ==================== NODEMAILER ====================
const transporter = nodemailer.createTransport({
  service: 'gmail',
  auth: {
    user: process.env.EMAIL_USER || 'your-email@gmail.com',
    pass: process.env.EMAIL_PASS || 'your-app-password'
  }
});

async function sendRideReceipt(toEmail, details) {
  if (!toEmail) return;
  try {
    await transporter.sendMail({
      from: '"P-Safe" <no-reply@psafe.com>',
      to: toEmail,
      subject: 'Your P-Safe Ride Receipt',
      html: `
        <h2>Ride Completed Successfully</h2>
        <p><strong>Fare:</strong> UGX ${details.fare || 0}</p>
        <p><strong>From:</strong> ${details.pickup || ''}</p>
        <p><strong>To:</strong> ${details.destination || ''}</p>
        <p>Thank you for using P-Safe!</p>
      `
    });
    console.log('Receipt email sent to', toEmail);
  } catch (err) {
    console.error('Email failed:', err.message);
  }
}

const otpStore = new Map();

function calculateFare(distanceKm, vehicleType) {
  const isCar = vehicleType?.toLowerCase() === 'car';
  const baseFare = isCar ? 5000 : 2000;
  const perKm = isCar ? 1800 : 800;
  const fare = baseFare + (distanceKm * perKm);
  const commission = fare * 0.15;
  return {
    fare: Math.round(fare),
    driverEarning: Math.round(fare - commission),
    commission: Math.round(commission)
  };
}

// ==================== AUTH ====================
app.post('/send-otp', async (req, res) => {
  const { phone } = req.body;
  const otp = Math.floor(100000 + Math.random() * 900000).toString();
  otpStore.set(phone, { otp, expires: Date.now() + 5 * 60 * 1000 });

  try {
    await sms.send({
      to: [phone.startsWith('+') ? phone : `+256${phone.replace(/^0/, '')}`],
      message: `Your P-Safe OTP is ${otp}. Valid for 5 minutes.`
    });
    console.log(`OTP sent to ${phone}: ${otp}`);
    res.json({ success: true, message: 'OTP sent' });
  } catch (err) {
    console.error('SMS failed:', err.message);
    res.status(500).json({ error: 'Failed to send OTP' });
  }
});

app.post('/verify-otp', (req, res) => {
  const { phone, otp } = req.body;
  const record = otpStore.get(phone);
  if (!record || record.otp !== otp || Date.now() > record.expires) {
    return res.status(400).json({ error: 'Invalid or expired OTP' });
  }
  otpStore.delete(phone);
  res.json({ success: true });
});

app.post('/register/customer', async (req, res) => {
  const { fullName, phone, email, password } = req.body;
  if (!fullName || !phone || !password || password.length < 8) {
    return res.status(400).json({ error: 'Full name, phone and password (min 8) required' });
  }
  const hash = await bcrypt.hash(password, 10);
  try {
    const result = await pool.query(
      `INSERT INTO users (role, full_name, phone, email, password_hash)
       VALUES ('customer', $1, $2, $3, $4) RETURNING id, full_name, phone, role`,
      [fullName, phone, email || null, hash]
    );
    res.json({ success: true, user: result.rows[0] });
  } catch (err) {
    res.status(400).json({ error: 'Phone already registered' });
  }
});

app.post('/register/driver', async (req, res) => {
  const { fullName, phone, nin, licensePlate, vehicleType, isElectric, password, gender, dob } = req.body;
  if (!fullName || !phone || !nin || !licensePlate || !password || password.length < 8) {
    return res.status(400).json({ error: 'Required fields missing or password too short' });
  }
  const hash = await bcrypt.hash(password, 10);
  try {
    const result = await pool.query(
      `INSERT INTO users (role, full_name, phone, nin, license_plate, vehicle_type, is_electric, password_hash, gender, dob)
       VALUES ('driver', $1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id, full_name, phone, role`,
      [fullName, phone, nin, licensePlate, vehicleType || 'Bike', !!isElectric, hash, gender || null, dob || null]
    );
    res.json({ success: true, user: result.rows[0] });
  } catch (err) {
    console.error(err);
    res.status(400).json({ error: 'Phone already registered or invalid data' });
  }
});

app.post('/login', async (req, res) => {
  const { phone, password } = req.body;
  const result = await pool.query('SELECT * FROM users WHERE phone = $1', [phone]);
  if (!result.rows.length) return res.status(401).json({ error: 'Invalid credentials' });
  const user = result.rows[0];
  const match = await bcrypt.compare(password, user.password_hash);
  if (!match) return res.status(401).json({ error: 'Invalid credentials' });
  res.json({
    success: true,
    user: {
      id: user.id,
      fullName: user.full_name,
      phone: user.phone,
      role: user.role,
      vehicleType: user.vehicle_type,
      isElectric: user.is_electric,
      gender: user.gender,
      dob: user.dob
    }
  });
});

// ==================== SOCKET.IO ====================
io.on('connection', (socket) => {
  console.log('Connected:', socket.id);

  socket.on('driver-online', async (data) => {
    await pool.query(
      `INSERT INTO drivers (socket_id, name, vehicle_type, is_online, location)
       VALUES ($1, $2, $3, true, ST_SetSRID(ST_MakePoint($4, $5), 4326))
       ON CONFLICT (socket_id) DO UPDATE
       SET is_online = true, name = $2, vehicle_type = $3,
           location = ST_SetSRID(ST_MakePoint($4, $5), 4326), updated_at = NOW()`,
      [socket.id, data.name, data.vehicleType, data.lng || 0, data.lat || 0]
    );
    socket.emit('online-success');
  });

  socket.on('driver-offline', async () => {
    await pool.query('UPDATE drivers SET is_online = false WHERE socket_id = $1', [socket.id]);
  });

  socket.on('request-ride', async (data) => {
    const rideId = 'ride_' + Date.now();
    const distanceKm = data.distance || 5;
    const pricing = calculateFare(distanceKm, data.vehicleType || 'Bike');

    await pool.query(
      `INSERT INTO rides (ride_id, customer_socket_id, pickup, destination, vehicle_type,
        distance_km, fare, driver_earning, platform_commission, pickup_location)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, ST_SetSRID(ST_MakePoint($10,$11),4326))`,
      [rideId, socket.id, data.pickup, data.destination, data.vehicleType,
       distanceKm, pricing.fare, pricing.driverEarning, pricing.commission,
       data.lng || 0, data.lat || 0]
    );

    const drivers = await pool.query(
      `SELECT socket_id FROM drivers
       WHERE is_online = true AND vehicle_type ILIKE $1
       AND ST_DWithin(location, ST_SetSRID(ST_MakePoint($2,$3),4326), 8000)`,
      [data.vehicleType || 'Bike', data.lng || 0, data.lat || 0]
    );

    drivers.rows.forEach(d => {
      io.to(d.socket_id).emit('new-ride-request', {
        rideId, pickup: data.pickup, destination: data.destination,
        fare: pricing.fare, driverEarning: pricing.driverEarning,
        vehicleType: data.vehicleType
      });
    });

    socket.emit('ride-requested', { rideId, fare: pricing.fare });
  });

  socket.on('accept-ride', async (data) => {
    const result = await pool.query(
      `UPDATE rides SET status='accepted', driver_socket_id=$1
       WHERE ride_id=$2 AND status='pending'
       RETURNING customer_socket_id, fare`,
      [socket.id, data.rideId]
    );
    if (result.rows.length) {
      const r = result.rows[0];
      io.to(r.customer_socket_id).emit('ride-accepted', {
        rideId: data.rideId,
        driverName: data.driverName || 'Driver',
        fare: r.fare,
        driverSocketId: socket.id
      });
    }
  });

  socket.on('driver-location-update', async (data) => {
    const result = await pool.query(
      `SELECT customer_socket_id FROM rides WHERE ride_id = $1 AND status = 'accepted'`,
      [data.rideId]
    );
    if (result.rows.length) {
      io.to(result.rows[0].customer_socket_id).emit('driver-location', { lat: data.lat, lng: data.lng });
    }
  });

  socket.on('complete-ride', async (data) => {
    const result = await pool.query(
      `UPDATE rides SET status='completed' WHERE ride_id=$1
       RETURNING driver_socket_id, driver_earning, customer_socket_id, fare, pickup, destination`,
      [data.rideId]
    );
    if (result.rows.length) {
      const r = result.rows[0];
      if (r.driver_socket_id) {
        await pool.query(
          `INSERT INTO driver_earnings (driver_socket_id, total_rides, total_earnings)
           VALUES ($1, 1, $2)
           ON CONFLICT (driver_socket_id) DO UPDATE
           SET total_rides = driver_earnings.total_rides + 1,
               total_earnings = driver_earnings.total_earnings + $2,
               updated_at = NOW()`,
          [r.driver_socket_id, r.driver_earning]
        );
      }
      if (r.customer_socket_id) {
        io.to(r.customer_socket_id).emit('ride-completed', { rideId: data.rideId });
      }
    }
  });

  socket.on('disconnect', async () => {
    await pool.query('UPDATE drivers SET is_online = false WHERE socket_id = $1', [socket.id]);
  });
});

// ==================== ADMIN & OTHER ====================
app.get('/admin/login', (req, res) => {
  res.send(`<form method="POST" action="/admin/login" style="max-width:300px;margin:100px auto;font-family:Arial">
    <h2>P-Safe Admin</h2>
    <input name="username" placeholder="Username" required style="width:100%;padding:10px;margin:8px 0"><br>
    <input name="password" type="password" placeholder="Password" required style="width:100%;padding:10px;margin:8px 0"><br>
    <button style="width:100%;padding:12px;background:#00A86B;color:white;border:none">Login</button>
  </form>`);
});

app.post('/admin/login', (req, res) => {
  if (req.body.username === ADMIN_USER && req.body.password === ADMIN_PASS) {
    req.session.isAdmin = true;
    return res.redirect('/admin');
  }
  res.redirect('/admin/login');
});

app.get('/admin/logout', (req, res) => req.session.destroy(() => res.redirect('/admin/login')));

app.use('/admin', (req, res, next) => {
  if (req.path === '/login' || req.session?.isAdmin) return next();
  res.redirect('/admin/login');
});

app.get('/admin/stats', async (req, res) => {
  const online = await pool.query('SELECT COUNT(*) FROM drivers WHERE is_online=true');
  const pending = await pool.query("SELECT COUNT(*) FROM rides WHERE status='pending'");
  const completed = await pool.query("SELECT COUNT(*) FROM rides WHERE status='completed'");
  const commission = await pool.query("SELECT COALESCE(SUM(platform_commission),0) as t FROM rides WHERE status='completed'");
  res.json({
    onlineDrivers: online.rows[0].count,
    pendingRides: pending.rows[0].count,
    completedRides: completed.rows[0].count,
    totalCommission: commission.rows[0].t
  });
});

app.get('/admin/rides', async (req, res) => {
  const result = await pool.query(`SELECT * FROM rides ORDER BY created_at DESC LIMIT 200`);
  res.json(result.rows);
});

app.get('/admin/drivers', async (req, res) => {
  const result = await pool.query(`SELECT name, vehicle_type, is_online, updated_at FROM drivers ORDER BY is_online DESC`);
  res.json(result.rows);
});

app.get('/earnings/:socketId', async (req, res) => {
  const result = await pool.query('SELECT * FROM driver_earnings WHERE driver_socket_id=$1', [req.params.socketId]);
  res.json(result.rows[0] || { total_rides: 0, total_earnings: 0 });
});

app.post('/rate-driver', async (req, res) => {
  const { rideId, driverSocketId, rating, comment } = req.body;
  await pool.query(
    `INSERT INTO driver_ratings (ride_id, driver_socket_id, rating, comment) VALUES ($1,$2,$3,$4)`,
    [rideId, driverSocketId, rating, comment || null]
  );
  res.json({ success: true });
});

app.get('/admin', (req, res) => res.sendFile(__dirname + '/admin.html'));

const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', () => console.log(`P-Safe Backend running on port ${PORT}`));