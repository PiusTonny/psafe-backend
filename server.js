const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const { Pool } = require('pg');
const bcrypt = require('bcrypt');

const app = express();
app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });

const useSsl = Boolean(process.env.DATABASE_URL) && process.env.DATABASE_SSL !== 'false';

const pool = new Pool({
  connectionString: process.env.DATABASE_URL || 'postgresql://postgres:bigearth18@localhost:5432/psafe',
  ssl: useSsl ? { rejectUnauthorized: false } : false
});

function generateReferralCode() {
  return 'PS' + Math.random().toString(36).substring(2, 8).toUpperCase();
}

function calculateFare(distanceKm, vehicleType, hasDiscount = false) {
  const isCar = vehicleType?.toLowerCase() === 'car';
  const baseFare = isCar ? 5000 : 2000;
  const perKm = isCar ? 1800 : 800;
  let fare = baseFare + (distanceKm * perKm);
  const commissionRate = hasDiscount ? 0.10 : 0.15;
  const commission = fare * commissionRate;
  return {
    fare: Math.round(fare),
    driverEarning: Math.round(fare - commission),
    commission: Math.round(commission)
  };
}

// ==================== HEALTH / ROOT ====================
app.get('/', (req, res) => {
  res.json({
    status: 'online',
    service: 'P-Safe Backend',
    timestamp: new Date().toISOString()
  });
});

// ==================== AUTH ====================
app.post('/register/customer', async (req, res) => {
  const { fullName, phone, email, password, country, city, referralCode } = req.body;
  if (!fullName || !phone || !password || password.length < 8) return res.status(400).json({ error: 'Required fields missing' });
  const hash = await bcrypt.hash(password, 10);
  const myReferralCode = generateReferralCode();
  try {
    const result = await pool.query(
      `INSERT INTO users (role, full_name, phone, email, password_hash, country, city, referral_code, referred_by)
       VALUES ('customer', $1, $2, $3, $4, $5, $6, $7, $8) RETURNING id, full_name, phone, role, referral_code`,
      [fullName, phone, email || null, hash, country || 'Uganda', city || null, myReferralCode, referralCode || null]
    );
    if (referralCode) {
      await pool.query(`UPDATE users SET successful_referrals = successful_referrals + 1 WHERE referral_code = $1 AND role = 'customer'`, [referralCode]);
      await pool.query(`UPDATE users SET free_rides_available = free_rides_available + 1 WHERE referral_code = $1 AND successful_referrals % 3 = 0`, [referralCode]);
    }
    res.json({ success: true, user: result.rows[0] });
  } catch (err) {
    res.status(400).json({ error: 'Phone already registered' });
  }
});

app.post('/register/driver', async (req, res) => {
  const { 
    fullName, phone, whatsapp, nin, licensePlate, vehicleType, isElectric, 
    doesCarHire, password, gender, dob, country, city, referralCode, 
    profilePicture, nationalIdImage, drivingLicenseImage 
  } = req.body;

  if (!fullName || !phone || !nin || !licensePlate || !password) {
    return res.status(400).json({ error: 'Required fields missing' });
  }

  const hash = await bcrypt.hash(password, 10);
  const myReferralCode = generateReferralCode();

  try {
    await pool.query(
      `INSERT INTO users (
        role, full_name, phone, whatsapp, nin, license_plate, vehicle_type, 
        is_electric, does_car_hire, password_hash, gender, dob, country, city, 
        referral_code, referred_by, profile_picture, national_id_image, 
        driving_license_image, is_subscription_active
      ) VALUES (
        'driver', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 
        $14, $15, $16, $17, $18, false
      )`,
      [
        fullName, phone, whatsapp || null, nin, licensePlate, vehicleType || 'Bike',
        !!isElectric, !!doesCarHire, hash, gender || null, dob || null,
        country || 'Uganda', city || null, myReferralCode, referralCode || null,
        profilePicture || null, nationalIdImage || null, drivingLicenseImage || null
      ]
    );

    if (referralCode) {
      await pool.query(`UPDATE users SET successful_referrals = successful_referrals + 1 WHERE referral_code = $1 AND role IN ('driver','provider')`, [referralCode]);
      await pool.query(`UPDATE users SET free_subscriptions = free_subscriptions + 1 WHERE referral_code = $1 AND successful_referrals % 3 = 0`, [referralCode]);
    }

    res.json({ success: true });
  } catch (err) {
    console.error(err);
    res.status(400).json({ error: 'Phone already registered or invalid data' });
  }
});

app.post('/register/provider', async (req, res) => {
  const { fullName, phone, whatsapp, email, businessName, goods, password, country, city, referralCode } = req.body;
  if (!fullName || !phone || !businessName || !goods || !password) return res.status(400).json({ error: 'Required fields missing' });
  const hash = await bcrypt.hash(password, 10);
  const myReferralCode = generateReferralCode();
  try {
    await pool.query(
      `INSERT INTO users (role, full_name, phone, whatsapp, email, business_name, goods, password_hash, country, city, referral_code, referred_by, is_subscription_active)
       VALUES ('provider', $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,false)`,
      [fullName, phone, whatsapp || null, email || null, businessName, goods, hash, country || 'Uganda', city || null, myReferralCode, referralCode || null]
    );
    if (referralCode) {
      await pool.query(`UPDATE users SET successful_referrals = successful_referrals + 1 WHERE referral_code = $1 AND role IN ('driver','provider')`, [referralCode]);
      await pool.query(`UPDATE users SET free_subscriptions = free_subscriptions + 1 WHERE referral_code = $1 AND successful_referrals % 3 = 0`, [referralCode]);
    }
    res.json({ success: true });
  } catch (err) {
    res.status(400).json({ error: 'Phone already registered' });
  }
});

app.post('/login', async (req, res) => {
  const { phone, password } = req.body;
  const result = await pool.query('SELECT * FROM users WHERE phone = $1', [phone]);
  if (!result.rows.length) return res.status(401).json({ error: 'Invalid credentials' });
  const user = result.rows[0];
  const match = await bcrypt.compare(password, user.password_hash);
  if (!match) return res.status(401).json({ error: 'Invalid credentials' });
  res.json({ success: true, user });
});

// ==================== WALLET ====================
app.get('/wallet/:userId', async (req, res) => {
  const user = await pool.query('SELECT wallet_balance, amount_owed, payment_method, free_rides_available, free_subscriptions, referral_code, is_subscription_active, documents_verified FROM users WHERE id = $1', [req.params.userId]);
  const transactions = await pool.query('SELECT * FROM wallet_transactions WHERE user_id = $1 ORDER BY created_at DESC LIMIT 30', [req.params.userId]);
  res.json({ ...user.rows[0], transactions: transactions.rows });
});

app.post('/wallet/topup', async (req, res) => {
  const { userId, amount } = req.body;
  await pool.query('UPDATE users SET wallet_balance = COALESCE(wallet_balance,0) + $1 WHERE id = $2', [amount, userId]);
  await pool.query('INSERT INTO wallet_transactions (user_id, amount, type, description) VALUES ($1,$2,$3,$4)', [userId, amount, 'topup', 'Wallet top-up']);
  res.json({ success: true });
});

app.post('/wallet/withdraw', async (req, res) => {
  const { userId, amount, phone } = req.body;
  const user = await pool.query('SELECT wallet_balance FROM users WHERE id = $1', [userId]);
  if ((user.rows[0].wallet_balance || 0) < amount) return res.status(400).json({ error: 'Insufficient balance' });
  await pool.query('UPDATE users SET wallet_balance = wallet_balance - $1 WHERE id = $2', [amount, userId]);
  await pool.query('INSERT INTO wallet_transactions (user_id, amount, type, description) VALUES ($1,$2,$3,$4)', [userId, -amount, 'withdraw', `Withdraw to ${phone}`]);
  res.json({ success: true });
});

app.post('/set-payment-method', async (req, res) => {
  const { userId, method } = req.body;
  await pool.query('UPDATE users SET payment_method = $1 WHERE id = $2', [method, userId]);
  res.json({ success: true });
});

// ==================== RIDE HISTORY ====================
app.get('/ride-history/:userId', async (req, res) => {
  const result = await pool.query(`
    SELECT r.*, u.full_name as driver_name 
    FROM rides r
    LEFT JOIN drivers d ON d.socket_id = r.driver_socket_id
    LEFT JOIN users u ON u.id = d.user_id
    WHERE r.customer_socket_id IN (SELECT socket_id FROM drivers WHERE user_id = $1)
       OR r.driver_socket_id IN (SELECT socket_id FROM drivers WHERE user_id = $1)
    ORDER BY r.created_at DESC LIMIT 50
  `, [req.params.userId]);
  res.json(result.rows);
});

// ==================== PROVIDERS (ONLY ACTIVE + VERIFIED) ====================
app.get('/providers/search', async (req, res) => {
  const { query, lat, lng, category } = req.query;
  let sql = `SELECT id, full_name, business_name, goods, phone, whatsapp, product_images, category,
    ST_Distance(location, ST_SetSRID(ST_MakePoint($1, $2), 4326)) / 1000 AS distance_km
    FROM users 
    WHERE role = 'provider' 
      AND is_subscription_active = true 
      AND (subscription_expiry IS NULL OR subscription_expiry > NOW())
      AND location IS NOT NULL`;
  const params = [lng || 32.5825, lat || 0.3476];
  let i = 3;
  if (query) { sql += ` AND (goods ILIKE $${i} OR business_name ILIKE $${i} OR category ILIKE $${i})`; params.push(`%${query}%`); i++; }
  if (category) { sql += ` AND category ILIKE $${i}`; params.push(`%${category}%`); }
  sql += ` ORDER BY location <-> ST_SetSRID(ST_MakePoint($1, $2), 4326)`;
  const result = await pool.query(sql, params);
  res.json(result.rows);
});

app.get('/car-hire', async (req, res) => {
  const result = await pool.query(`
    SELECT full_name AS name, vehicle_type, license_plate, phone, whatsapp 
    FROM users 
    WHERE role = 'driver' AND does_car_hire = true 
      AND is_subscription_active = true
      AND documents_verified = true
      AND (subscription_expiry IS NULL OR subscription_expiry > NOW())
  `);
  res.json(result.rows);
});

app.post('/update-images', async (req, res) => {
  const { userId, images, category } = req.body;
  await pool.query(`UPDATE users SET product_images = $1, category = $2 WHERE id = $3`, [images, category, userId]);
  res.json({ success: true });
});

app.post('/admin/activate-subscription', async (req, res) => {
  const { userId, type } = req.body;
  let days = 7;
  if (type === 'monthly') days = 30;
  if (type === 'yearly') days = 365;
  await pool.query(`
    UPDATE users SET 
      is_subscription_active = true,
      subscription_type = $1,
      subscription_expiry = NOW() + INTERVAL '${days} days',
      last_subscription_date = NOW()
    WHERE id = $2
  `, [type, userId]);
  res.json({ success: true });
});

app.post('/admin/verify-documents', async (req, res) => {
  const { userId } = req.body;
  await pool.query('UPDATE users SET documents_verified = true WHERE id = $1', [userId]);
  res.json({ success: true });
});

// ==================== SOCKET.IO ====================
io.on('connection', (socket) => {
  socket.on('driver-online', async (data) => {
    const user = await pool.query('SELECT is_subscription_active, subscription_expiry, documents_verified FROM users WHERE phone = $1', [data.phone]);
    if (!user.rows.length || !user.rows[0].is_subscription_active || !user.rows[0].documents_verified || (user.rows[0].subscription_expiry && new Date(user.rows[0].subscription_expiry) < new Date())) {
      socket.emit('subscription-required');
      return;
    }
    if (data.phone) {
      await pool.query(`UPDATE users SET location = ST_SetSRID(ST_MakePoint($1, $2), 4326) WHERE phone = $3`, [data.lng || 0, data.lat || 0, data.phone]);
    }
    await pool.query(
      `INSERT INTO drivers (socket_id, name, vehicle_type, is_online, location) VALUES ($1,$2,$3,true,ST_SetSRID(ST_MakePoint($4,$5),4326))
       ON CONFLICT (socket_id) DO UPDATE SET is_online=true, location=ST_SetSRID(ST_MakePoint($4,$5),4326), updated_at=NOW()`,
      [socket.id, data.name || 'Partner', data.vehicleType || 'Bike', data.lng || 0, data.lat || 0]
    );
  });

  socket.on('driver-offline', async () => {
    await pool.query('UPDATE drivers SET is_online = false WHERE socket_id = $1', [socket.id]);
  });

  socket.on('request-ride', async (data) => {
    const rideId = 'ride_' + Date.now();
    const pricing = calculateFare(data.distance || 5, data.vehicleType);
    await pool.query(
      `INSERT INTO rides (ride_id, customer_socket_id, pickup, destination, vehicle_type, distance_km, fare, driver_earning, platform_commission, pickup_location)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, ST_SetSRID(ST_MakePoint($10,$11),4326))`,
      [rideId, socket.id, data.pickup, data.destination, data.vehicleType, data.distance || 5, pricing.fare, pricing.driverEarning, pricing.commission, data.lng || 0, data.lat || 0]
    );
    const drivers = await pool.query(
      `SELECT socket_id FROM drivers d
       JOIN users u ON u.id = d.user_id
       WHERE d.is_online = true AND d.vehicle_type ILIKE $1 
         AND u.is_subscription_active = true
         AND u.documents_verified = true
         AND (u.subscription_expiry IS NULL OR u.subscription_expiry > NOW())
         AND ST_DWithin(d.location, ST_SetSRID(ST_MakePoint($2,$3),4326), 8000)`,
      [data.vehicleType || 'Bike', data.lng || 0, data.lat || 0]
    );
    drivers.rows.forEach(d => io.to(d.socket_id).emit('new-ride-request', { rideId, ...data, fare: pricing.fare, driverEarning: pricing.driverEarning }));
    socket.emit('ride-requested', { rideId, fare: pricing.fare });
  });

  socket.on('accept-ride', async (data) => {
    const result = await pool.query(`UPDATE rides SET status='accepted', driver_socket_id=$1 WHERE ride_id=$2 AND status='pending' RETURNING customer_socket_id, fare`, [socket.id, data.rideId]);
    if (result.rows.length) {
      io.to(result.rows[0].customer_socket_id).emit('ride-accepted', { rideId: data.rideId, driverName: data.driverName || 'Driver', fare: result.rows[0].fare });
    }
  });

  socket.on('driver-location-update', async (data) => {
    const result = await pool.query(`SELECT customer_socket_id FROM rides WHERE ride_id = $1 AND status = 'accepted'`, [data.rideId]);
    if (result.rows.length) io.to(result.rows[0].customer_socket_id).emit('driver-location', { lat: data.lat, lng: data.lng });
  });

  socket.on('complete-ride', async (data) => {
    const result = await pool.query(
      `UPDATE rides SET status='completed' WHERE ride_id=$1 RETURNING driver_socket_id, platform_commission, customer_socket_id`,
      [data.rideId]
    );
    if (result.rows.length) {
      const r = result.rows[0];
      if (r.driver_socket_id) {
        await pool.query(`UPDATE users SET amount_owed = COALESCE(amount_owed,0) + $1 WHERE id = (SELECT user_id FROM drivers WHERE socket_id = $2 LIMIT 1)`, [r.platform_commission, r.driver_socket_id]);
      }
      if (r.customer_socket_id) io.to(r.customer_socket_id).emit('ride-completed', { rideId: data.rideId });
    }
  });

  socket.on('disconnect', async () => {
    await pool.query('UPDATE drivers SET is_online = false WHERE socket_id = $1', [socket.id]);
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', () => console.log(`P-Safe Backend running on port ${PORT}`));