"use strict";
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { Pool } = require("pg");
const { UserError, hitCount, limit } = require("./util");
const { loadSheetConfig, createCatalog } = require("./catalog");
const { mailEnabled } = require("./mail");
const { bank } = require("./vietqr");
const accounts = require("./accounts");
const orders = require("./orders");
const chat = require("./chat");
const sheets = require("./sheets");
const shipping = require("./shipping");

const { ADMIN_USER = "admin", ADMIN_PASSWORD, DB_HOST, DB_PORT, DB_NAME, DB_USER, DB_PASSWORD } = process.env;
if (!ADMIN_PASSWORD || ADMIN_PASSWORD === "replace_me") throw new Error("Set ADMIN_PASSWORD in .env");

const pool = new Pool({ host: DB_HOST, port: Number(DB_PORT) || 5432, database: DB_NAME, user: DB_USER, password: DB_PASSWORD, connectionTimeoutMillis: 5000 });
pool.on("error", error => console.error("db:", error.message));
const getCatalog = createCatalog(loadSheetConfig(path.join(__dirname, "google-sheets-config.js")));
const adminPage = fs.readFileSync(path.join(__dirname, "admin.html"));
const adminCatalog = fs.readFileSync(path.join(__dirname, "admin-catalog.js"));

const COOKIE = "shop_session";
const digest = value => crypto.createHash("sha256").update(value).digest();
const adminDigest = digest(`${ADMIN_USER}:${ADMIN_PASSWORD}`);
// Requests come through gw-caddy, which sets X-Forwarded-* itself
const clientIp = req => String(req.headers["x-forwarded-for"] || req.socket.remoteAddress).split(",").pop().trim();
const sessionToken = req => new RegExp(`(?:^|;\\s*)${COOKIE}=([\\w-]+)`).exec(req.headers.cookie || "")?.[1] || "";

function sessionCookie(req, token) {
  const secure = req.headers["x-forwarded-proto"] === "https" ? "; Secure" : "";
  return { "Set-Cookie": `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${token ? accounts.SESSION_DAYS * 86400 : 0}${secure}` };
}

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
  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { /* handled below */ }
  if (!body || typeof body !== "object") throw new UserError("Yêu cầu không hợp lệ.");
  return body;
}

function isAdmin(req, res) {
  const key = `admin:${clientIp(req)}`;
  if (hitCount(key, 0) >= 20) { send(res, 429, { error: "Sai mật khẩu quá nhiều lần. Thử lại sau 10 phút." }); return false; }
  const encoded = /^Basic (.+)$/i.exec(req.headers.authorization || "")?.[1];
  if (encoded && crypto.timingSafeEqual(digest(Buffer.from(encoded, "base64").toString("utf8")), adminDigest)) return true;
  if (encoded) hitCount(key, 1);
  send(res, 401, { error: "Cần đăng nhập." }, { "WWW-Authenticate": 'Basic realm="Shop admin", charset="UTF-8"' });
  return false;
}

const currentUser = req => accounts.userFromToken(pool, sessionToken(req));
async function requireUser(req) {
  const user = await currentUser(req);
  if (!user) throw new UserError("Vui lòng đăng nhập.", 401);
  return user;
}

// "METHOD /path/:id" -> handler({ req, res, id, query }); the return value is sent as JSON
const OK = { ok: true };
const signIn = action => async ({ req, res }) => send(res, 200, OK, sessionCookie(req, await action(await readJson(req), clientIp(req))));
const routes = {
  "GET /api/health": async () => { await pool.query("SELECT 1"); return OK; },
  "GET /api/config": async ({ req }) => {
    const user = await currentUser(req);
    return { register: mailEnabled, bank: Boolean(bank), user: user && { ...user, id: Number(user.id) }, unread: user ? await chat.unreadFor(pool, user.id) : 0 };
  },

  "POST /api/auth/code": async ({ req }) => { await accounts.sendCode(pool, await readJson(req), clientIp(req)); return OK; },
  "POST /api/auth/register": signIn(body => accounts.register(pool, body)),
  "POST /api/auth/reset": signIn(body => accounts.resetPassword(pool, body)),
  "POST /api/auth/login": signIn((body, ip) => accounts.login(pool, body, ip)),
  "POST /api/auth/logout": async ({ req, res }) => {
    await readJson(req);
    await accounts.logout(pool, sessionToken(req));
    send(res, 200, OK, sessionCookie(req, ""));
  },
  "PATCH /api/me": async ({ req }) => { const user = await requireUser(req); await accounts.updateProfile(pool, user, await readJson(req)); return OK; },
  "POST /api/me/password": async ({ req }) => {
    const user = await requireUser(req);
    await accounts.changePassword(pool, user, await readJson(req), sessionToken(req));
    return OK;
  },
  "GET /api/me/orders": async ({ req }) => orders.listForUser(pool, (await requireUser(req)).id),

  "POST /api/orders": async ({ req, res }) => {
    const body = await readJson(req);
    limit(`order:${clientIp(req)}`, 20);
    send(res, 201, await orders.createOrder(pool, getCatalog, body, await currentUser(req)));
  },
  "GET /api/orders/:id": async ({ req, id, query }) => orders.readOrder(pool, id, query.get("key"), await currentUser(req)),
  "POST /api/orders/:id/cancel": async ({ req, id }) => {
    const body = await readJson(req);
    await orders.cancelOrder(pool, id, body.key, await currentUser(req));
    return OK;
  },

  "GET /api/chat": async ({ req, query }) => chat.readMessages(pool, (await requireUser(req)).id, query.get("after"), false),
  "POST /api/chat": async ({ req }) => { const user = await requireUser(req); await chat.sendMessage(pool, user.id, await readJson(req), false); return OK; },

  "GET /admin/": ({ res }) => send(res, 200, adminPage, { "Content-Type": "text/html; charset=utf-8", "X-Frame-Options": "DENY" }),
  "GET /admin/catalog.js": ({ res }) => send(res, 200, adminCatalog, { "Content-Type": "text/javascript; charset=utf-8" }),
  "GET /admin/settings": () => ({ sheets: sheets.sheetsEnabled, carriers: shipping.carrierList() }),
  "GET /admin/catalog": () => sheets.readSheets(),
  "POST /admin/catalog": async ({ req }) => sheets.saveRow(await readJson(req)),
  "DELETE /admin/catalog": async ({ req }) => sheets.deleteRow(await readJson(req)),
  "PATCH /admin/orders/:id/shipping": async ({ req, id }) => shipping.setShipping(pool, id, await readJson(req)),
  "POST /admin/orders/:id/shipping": async ({ req, id }) => { await readJson(req); await shipping.refreshNow(pool, id); return OK; },
  "GET /admin/orders": ({ query }) => orders.listOrders(pool, query.get("status"), query.get("before")),
  "PATCH /admin/orders/:id": async ({ req, id }) => { await orders.updateOrder(pool, id, await readJson(req)); return OK; },
  "GET /admin/chats": () => chat.listChats(pool),
  "GET /admin/chats/:id": ({ id, query }) => chat.readMessages(pool, id, query.get("after"), true),
  "POST /admin/chats/:id": async ({ req, id }) => { await chat.sendMessage(pool, id, await readJson(req), true); return OK; }
};

async function handle(req, res) {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname === "/admin") return send(res, 308, {}, { Location: "/admin/" });
  if (url.pathname.startsWith("/admin/") && !isAdmin(req, res)) return;
  const id = /\/(\d{1,18})(?=\/|$)/.exec(url.pathname)?.[1];
  const route = routes[`${req.method} ${id ? url.pathname.replace(`/${id}`, "/:id") : url.pathname}`];
  if (!route) return send(res, 404, { error: "Không tìm thấy." });
  const result = await route({ req, res, id, query: url.searchParams });
  if (!res.headersSent) send(res, 200, result);
}

const server = http.createServer((req, res) => {
  handle(req, res).catch(error => {
    if (!(error instanceof UserError)) console.error(req.method, req.url.split("?")[0], error);
    if (res.headersSent) return res.destroy();
    if (error instanceof UserError) send(res, error.status, { error: error.message });
    else send(res, 503, { error: "Hệ thống đang bận. Vui lòng thử lại hoặc liên hệ shop qua Zalo." });
  });
});

async function start() {
  for (;;) {
    try { await pool.query(accounts.SCHEMA + orders.SCHEMA + chat.SCHEMA); break; }
    catch (error) {
      console.error("Waiting for database:", error.message);
      await new Promise(resolve => setTimeout(resolve, 3000));
    }
  }
  setInterval(() => accounts.purgeExpired(pool).catch(error => console.error("purge:", error.message)), 3600_000).unref();
  shipping.startPolling(pool);
  const features = { email: mailEnabled, "bank transfer": bank, "sheet editing": sheets.sheetsEnabled, ...Object.fromEntries(shipping.carrierList().slice(0, 2).map(carrier => [carrier.name, carrier.auto])) };
  server.listen(3000, () => console.log(`shop-api listening on 3000 (${Object.entries(features).map(([name, on]) => `${name}: ${on ? "on" : "off"}`).join(", ")})`));
}
start();
process.on("SIGTERM", () => {
  server.close(() => pool.end().then(() => process.exit(0)));
  server.closeIdleConnections();
});
