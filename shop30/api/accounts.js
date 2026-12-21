"use strict";
const crypto = require("node:crypto");
const { promisify } = require("node:util");
const { UserError, text, phoneNumber, coordinates, hitCount, limit } = require("./util");
const { mailEnabled, sendMail } = require("./mail");

const scrypt = promisify(crypto.scrypt);
const SESSION_DAYS = 30;
const CODE_MINUTES = 10;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS shop_users (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email         text NOT NULL UNIQUE,
  name          text NOT NULL,
  phone         text NOT NULL DEFAULT '',
  address       text NOT NULL DEFAULT '',
  password_hash text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE shop_users ADD COLUMN IF NOT EXISTS lat double precision;
ALTER TABLE shop_users ADD COLUMN IF NOT EXISTS lng double precision;
CREATE TABLE IF NOT EXISTS shop_sessions (
  token_hash    text PRIMARY KEY,
  user_id       bigint NOT NULL REFERENCES shop_users(id) ON DELETE CASCADE,
  expires_at    timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS shop_email_codes (
  email         text NOT NULL,
  purpose       text NOT NULL CHECK (purpose IN ('register','reset')),
  code_hash     text NOT NULL,
  attempts      integer NOT NULL DEFAULT 0,
  expires_at    timestamptz NOT NULL,
  PRIMARY KEY (email, purpose)
);
`;

const sha256 = value => crypto.createHash("sha256").update(value).digest("hex");

function emailAddress(value) {
  const email = text(value, "email", 200).toLowerCase();
  if (!/^[^\s@<>",;:]+@[^\s@<>",;:]+\.[^\s@<>",;:]+$/.test(email)) throw new UserError("Email không hợp lệ.");
  return email;
}
function newPassword(value) {
  if (typeof value !== "string" || value.length < 8) throw new UserError("Mật khẩu cần ít nhất 8 ký tự.");
  if (value.length > 200) throw new UserError("Mật khẩu quá dài.");
  return value;
}
async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  return `${salt.toString("hex")}:${(await scrypt(password, salt, 32)).toString("hex")}`;
}
async function checkPassword(password, stored) {
  const [salt, hash] = stored.split(":");
  return crypto.timingSafeEqual(await scrypt(String(password ?? "").slice(0, 200), Buffer.from(salt, "hex"), 32), Buffer.from(hash, "hex"));
}
// Compared against when the email is unknown, so both cases take the same time
const dummyHash = hashPassword(crypto.randomBytes(16).toString("hex"));

async function sendCode(pool, body, ip) {
  if (!mailEnabled) throw new UserError("Shop chưa bật gửi email xác thực. Vui lòng liên hệ qua Zalo.", 503);
  const purpose = body?.purpose;
  if (purpose !== "register" && purpose !== "reset") throw new UserError("Yêu cầu không hợp lệ.");
  const email = emailAddress(body.email);
  limit(`code-ip:${ip}`, 15);
  limit(`code:${purpose}:${email}`, 3);
  const exists = (await pool.query("SELECT 1 FROM shop_users WHERE email = $1", [email])).rowCount > 0;

  // The reply never reveals whether the address has an account
  if (purpose === "register" && exists) {
    return sendMail(email, "Bạn đã có tài khoản An Nhi", "Email này đã có tài khoản tại An Nhi. Hãy đăng nhập, hoặc dùng mục \"Quên mật khẩu\" nếu bạn không nhớ mật khẩu.\n\nNếu bạn không yêu cầu, hãy bỏ qua email này.");
  }
  if (purpose === "reset" && !exists) return;

  const code = String(crypto.randomInt(1_000_000)).padStart(6, "0");
  await pool.query(
    `INSERT INTO shop_email_codes (email, purpose, code_hash, expires_at) VALUES ($1, $2, $3, now() + $4 * interval '1 minute')
     ON CONFLICT (email, purpose) DO UPDATE SET code_hash = excluded.code_hash, expires_at = excluded.expires_at, attempts = 0`,
    [email, purpose, sha256(`${email}:${code}`), CODE_MINUTES]);
  const action = purpose === "register" ? "đăng ký tài khoản" : "đặt lại mật khẩu";
  const sending = sendMail(email, `${code} là mã xác thực An Nhi`, `Mã ${action} của bạn là: ${code}\n\nMã có hiệu lực trong ${CODE_MINUTES} phút. Không chia sẻ mã này cho bất kỳ ai.\nNếu bạn không yêu cầu, hãy bỏ qua email này.`);
  if (purpose === "register") await sending;
  else sending.catch(error => console.error("mail:", error.message));
}

async function useCode(pool, email, purpose, code) {
  const { rows } = await pool.query(
    `UPDATE shop_email_codes SET attempts = attempts + 1
     WHERE email = $1 AND purpose = $2 AND expires_at > now() AND attempts < 5 RETURNING code_hash`, [email, purpose]);
  const given = sha256(`${email}:${String(code ?? "").trim()}`);
  if (!rows.length || !crypto.timingSafeEqual(Buffer.from(rows[0].code_hash), Buffer.from(given))) throw new UserError("Mã xác thực sai hoặc đã hết hạn.");
  const { rowCount } = await pool.query("DELETE FROM shop_email_codes WHERE email = $1 AND purpose = $2 AND code_hash = $3", [email, purpose, given]);
  if (!rowCount) throw new UserError("Mã xác thực đã được sử dụng.");
}

async function openSession(pool, userId) {
  const token = crypto.randomBytes(32).toString("base64url");
  await pool.query("INSERT INTO shop_sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + $3 * interval '1 day')", [sha256(token), userId, SESSION_DAYS]);
  return token;
}

// The password comes with the code, so whoever can read the mailbox chooses it
async function register(pool, body) {
  const email = emailAddress(body?.email), name = text(body.name, "họ tên", 100), password = newPassword(body.password);
  await useCode(pool, email, "register", body.code);
  const { rows } = await pool.query(
    "INSERT INTO shop_users (email, name, password_hash) VALUES ($1, $2, $3) ON CONFLICT (email) DO NOTHING RETURNING id",
    [email, name, await hashPassword(password)]);
  if (!rows.length) throw new UserError("Email này đã có tài khoản. Vui lòng đăng nhập.", 409);
  return openSession(pool, rows[0].id);
}

async function resetPassword(pool, body) {
  const email = emailAddress(body?.email), password = newPassword(body.password);
  await useCode(pool, email, "reset", body.code);
  const { rows } = await pool.query("UPDATE shop_users SET password_hash = $2 WHERE email = $1 RETURNING id", [email, await hashPassword(password)]);
  if (!rows.length) throw new UserError("Không tìm thấy tài khoản.", 404);
  await pool.query("DELETE FROM shop_sessions WHERE user_id = $1", [rows[0].id]);
  return openSession(pool, rows[0].id);
}

async function login(pool, body, ip) {
  const email = emailAddress(body?.email), keys = [[`login:${ip}:${email}`, 10], [`login:${ip}`, 50]];
  if (keys.some(([key, max]) => hitCount(key, 0) >= max)) throw new UserError("Đăng nhập sai quá nhiều lần. Vui lòng thử lại sau 10 phút.", 429);
  const { rows: [user] } = await pool.query("SELECT id, password_hash FROM shop_users WHERE email = $1", [email]);
  const matches = await checkPassword(body.password, user?.password_hash || await dummyHash);
  if (!user || !matches) {
    keys.forEach(([key]) => hitCount(key, 1));
    throw new UserError("Email hoặc mật khẩu không đúng.", 401);
  }
  return openSession(pool, user.id);
}

async function userFromToken(pool, token) {
  if (!token) return null;
  const { rows } = await pool.query(
    `SELECT u.id, u.email, u.name, u.phone, u.address, u.lat, u.lng FROM shop_sessions s JOIN shop_users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > now()`, [sha256(token)]);
  return rows[0] || null;
}

const logout = (pool, token) => pool.query("DELETE FROM shop_sessions WHERE token_hash = $1", [sha256(token || "")]);

async function updateProfile(pool, user, body) {
  await pool.query("UPDATE shop_users SET name = $2, phone = $3, address = $4, lat = $5, lng = $6 WHERE id = $1",
    [user.id, text(body?.name, "họ tên", 100), phoneNumber(body.phone, false), text(body.address, "địa chỉ", 300, false), ...coordinates(body)]);
}

async function changePassword(pool, user, body, token) {
  const password = newPassword(body?.password);
  limit(`password:${user.id}`, 10);
  const { rows: [row] } = await pool.query("SELECT password_hash FROM shop_users WHERE id = $1", [user.id]);
  if (!await checkPassword(body.current, row.password_hash)) throw new UserError("Mật khẩu hiện tại không đúng.");
  await pool.query("UPDATE shop_users SET password_hash = $2 WHERE id = $1", [user.id, await hashPassword(password)]);
  // Sign out every other device
  await pool.query("DELETE FROM shop_sessions WHERE user_id = $1 AND token_hash <> $2", [user.id, sha256(token)]);
}

const purgeExpired = pool => pool.query("DELETE FROM shop_sessions WHERE expires_at < now(); DELETE FROM shop_email_codes WHERE expires_at < now()");

module.exports = { SCHEMA, SESSION_DAYS, sendCode, register, resetPassword, login, logout, userFromToken, updateProfile, changePassword, purgeExpired };
