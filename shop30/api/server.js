"use strict";
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { Pool } = require("pg");
const { loadSheetConfig, createCatalog } = require("./catalog");
const { SCHEMA, UserError, createOrder, listOrders, setStatus } = require("./orders");

const { ADMIN_USER = "admin", ADMIN_PASSWORD, DB_HOST, DB_PORT, DB_NAME, DB_USER, DB_PASSWORD } = process.env;
if (!ADMIN_PASSWORD || ADMIN_PASSWORD === "replace_me") throw new Error("Set ADMIN_PASSWORD in .env");

const pool = new Pool({ host: DB_HOST, port: Number(DB_PORT) || 5432, database: DB_NAME, user: DB_USER, password: DB_PASSWORD, connectionTimeoutMillis: 5000 });
pool.on("error", error => console.error("db:", error.message));
const getCatalog = createCatalog(loadSheetConfig(path.join(__dirname, "google-sheets-config.js")));
const adminPage = fs.readFileSync(path.join(__dirname, "admin.html"));

const digest = value => crypto.createHash("sha256").update(value).digest();
const adminDigest = digest(`${ADMIN_USER}:${ADMIN_PASSWORD}`);

// Per-address counters: orders sent and failed admin logins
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
// Requests come through gw-caddy, which sets X-Forwarded-For itself
const clientIp = req => String(req.headers["x-forwarded-for"] || req.socket.remoteAddress).split(",").pop().trim();

function send(res, status, body, headers = {}) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...headers });
  res.end(Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

async function readJson(req) {
  // Requiring JSON also stops cross-site HTML forms
  if (!/^application\/json\b/i.test(req.headers["content-type"] || "")) throw new UserError("Yêu cầu không hợp lệ.", 415);
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 64 * 1024) throw new UserError("Dữ liệu quá lớn.", 413);
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw new UserError("Yêu cầu không hợp lệ."); }
}

function isAdmin(req, res) {
  const key = `login:${clientIp(req)}`;
  if (hitCount(key, 0) >= 20) { send(res, 429, { error: "Sai mật khẩu quá nhiều lần. Thử lại sau 10 phút." }); return false; }
  const encoded = /^Basic (.+)$/i.exec(req.headers.authorization || "")?.[1];
  if (encoded && crypto.timingSafeEqual(digest(Buffer.from(encoded, "base64").toString("utf8")), adminDigest)) return true;
  if (encoded) hitCount(key, 1);
  send(res, 401, { error: "Cần đăng nhập." }, { "WWW-Authenticate": 'Basic realm="Shop admin", charset="UTF-8"' });
  return false;
}

async function handle(req, res) {
  const url = new URL(req.url, "http://localhost");
  const route = `${req.method} ${url.pathname}`;
  if (route === "GET /api/health") {
    await pool.query("SELECT 1");
    return send(res, 200, { ok: true });
  }
  if (route === "POST /api/orders") {
    const body = await readJson(req);
    if (hitCount(`order:${clientIp(req)}`, 1) > 20) throw new UserError("Bạn gửi quá nhiều lần. Vui lòng thử lại sau ít phút.", 429);
    const order = await createOrder(pool, getCatalog, body);
    return send(res, 201, { id: Number(order.id), total: Number(order.total) });
  }
  if (url.pathname === "/admin") return send(res, 308, {}, { Location: "/admin/" });
  if (url.pathname.startsWith("/admin/")) {
    if (!isAdmin(req, res)) return;
    if (route === "GET /admin/") {
      return send(res, 200, adminPage, { "Content-Type": "text/html; charset=utf-8", "X-Frame-Options": "DENY" });
    }
    if (route === "GET /admin/orders") return send(res, 200, await listOrders(pool, url.searchParams.get("status"), url.searchParams.get("before")));
    const id = /^\/admin\/orders\/(\d{1,18})$/.exec(url.pathname)?.[1];
    if (id && req.method === "PATCH") {
      await setStatus(pool, id, (await readJson(req))?.status);
      return send(res, 200, { ok: true });
    }
  }
  send(res, 404, { error: "Không tìm thấy." });
}

const server = http.createServer((req, res) => {
  handle(req, res).catch(error => {
    if (!(error instanceof UserError)) console.error(req.method, req.url, error);
    if (res.headersSent) return res.destroy();
    if (error instanceof UserError) send(res, error.status, { error: error.message });
    else send(res, 503, { error: "Hệ thống đang bận. Vui lòng thử lại hoặc liên hệ shop qua Zalo." });
  });
});

async function start() {
  for (;;) {
    try { await pool.query(SCHEMA); break; }
    catch (error) {
      console.error("Waiting for database:", error.message);
      await new Promise(resolve => setTimeout(resolve, 3000));
    }
  }
  server.listen(3000, () => console.log("shop-api listening on 3000"));
}
start();
process.on("SIGTERM", () => {
  server.close(() => pool.end().then(() => process.exit(0)));
  server.closeIdleConnections();
});
