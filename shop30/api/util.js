"use strict";

// Errors whose message is safe to show to the customer
class UserError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

function text(value, label, max, required = true) {
  const result = typeof value === "string" ? value.replace(/\0/g, "").trim() : "";
  if (required && !result) throw new UserError(`Vui lòng nhập ${label}.`);
  if (result.length > max) throw new UserError(`Phần ${label} quá dài (tối đa ${max} ký tự).`);
  return result;
}

function phoneNumber(value, required = true) {
  const phone = text(value, "số điện thoại", 30, required).replace(/[\s.()-]/g, "").replace(/^\+?84(?=\d{9}$)/, "0");
  if ((phone || required) && !/^0\d{9}$/.test(phone)) throw new UserError("Số điện thoại không hợp lệ.");
  return phone;
}

// Delivery pin: both numbers or neither
function coordinates(body) {
  const blank = value => value === undefined || value === null || value === "";
  if (blank(body.lat) && blank(body.lng)) return [null, null];
  const lat = Number(body.lat), lng = Number(body.lng);
  if (blank(body.lat) || blank(body.lng) || !(Math.abs(lat) <= 90) || !(Math.abs(lng) <= 180)) throw new UserError("Vị trí trên bản đồ không hợp lệ.");
  return [lat, lng];
}

// In-memory counters over a 10 minute window
const WINDOW_MS = 10 * 60_000;
const hits = new Map();
setInterval(() => { for (const [key, entry] of hits) if (entry.until < Date.now()) hits.delete(key); }, 60_000).unref();
function hitCount(key, add) {
  let entry = hits.get(key);
  if (!entry || entry.until < Date.now()) entry = { count: 0, until: Date.now() + WINDOW_MS };
  entry.count += add;
  if (entry.count) hits.set(key, entry);
  return entry.count;
}
function limit(key, max) {
  if (hitCount(key, 1) > max) throw new UserError("Bạn thao tác quá nhiều lần. Vui lòng thử lại sau 10 phút.", 429);
}

module.exports = { UserError, text, phoneNumber, coordinates, hitCount, limit };
