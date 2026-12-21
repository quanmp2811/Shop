"use strict";
const { UserError, text, phoneNumber, coordinates } = require("./util");
const { bank, transferInfo } = require("./vietqr");
const { describe } = require("./shipping");

const STATUSES = ["new", "confirmed", "shipping", "done", "cancelled"];

const SCHEMA = `
CREATE TABLE IF NOT EXISTS shop_orders (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  request_id   uuid NOT NULL UNIQUE,
  name         text NOT NULL,
  phone        text NOT NULL,
  address      text NOT NULL,
  note         text NOT NULL DEFAULT '',
  total        bigint NOT NULL,
  status       text NOT NULL DEFAULT 'new' CHECK (status IN ('new','confirmed','shipping','done','cancelled')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS shop_order_items (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id     bigint NOT NULL REFERENCES shop_orders(id) ON DELETE CASCADE,
  product_id   text NOT NULL,
  variant_id   text NOT NULL DEFAULT '',
  name         text NOT NULL,
  color        text NOT NULL DEFAULT '',
  size         text NOT NULL DEFAULT '',
  price        bigint NOT NULL,
  quantity     integer NOT NULL CHECK (quantity > 0)
);
ALTER TABLE shop_orders ADD COLUMN IF NOT EXISTS user_id bigint REFERENCES shop_users(id) ON DELETE SET NULL;
ALTER TABLE shop_orders ADD COLUMN IF NOT EXISTS payment_method text NOT NULL DEFAULT 'cod' CHECK (payment_method IN ('cod','bank'));
ALTER TABLE shop_orders ADD COLUMN IF NOT EXISTS paid_at timestamptz;
ALTER TABLE shop_orders ADD COLUMN IF NOT EXISTS lat double precision;
ALTER TABLE shop_orders ADD COLUMN IF NOT EXISTS lng double precision;
ALTER TABLE shop_orders ADD COLUMN IF NOT EXISTS carrier text NOT NULL DEFAULT '';
ALTER TABLE shop_orders ADD COLUMN IF NOT EXISTS tracking_code text NOT NULL DEFAULT '';
ALTER TABLE shop_orders ADD COLUMN IF NOT EXISTS shipping_status text NOT NULL DEFAULT '';
ALTER TABLE shop_orders ADD COLUMN IF NOT EXISTS shipping_state text NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS shop_orders_user_idx ON shop_orders(user_id, id DESC);
CREATE INDEX IF NOT EXISTS shop_order_items_order_idx ON shop_order_items(order_id);
CREATE INDEX IF NOT EXISTS shop_orders_status_idx ON shop_orders(status, id DESC);
`;

function parseOrder(body) {
  if (!body || typeof body !== "object") throw new UserError("Dữ liệu đơn hàng không hợp lệ.");
  const requestId = String(body.requestId || "");
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(requestId)) throw new UserError("Dữ liệu đơn hàng không hợp lệ.");
  const name = text(body.name, "họ tên", 100);
  const phone = phoneNumber(body.phone);
  const address = text(body.address, "địa chỉ", 300);
  const [lat, lng] = coordinates(body);
  const note = text(body.note, "ghi chú", 500, false);
  const payment = body.payment === "bank" ? "bank" : "cod";
  if (payment === "bank" && !bank) throw new UserError("Shop chưa nhận chuyển khoản. Vui lòng chọn thanh toán khi nhận hàng.");
  if (!Array.isArray(body.items) || !body.items.length) throw new UserError("Giỏ hàng đang trống.");
  if (body.items.length > 50) throw new UserError("Giỏ hàng có quá nhiều sản phẩm.");
  const merged = new Map();
  for (const item of body.items) {
    const id = String(item?.id ?? ""), variantId = String(item?.variantId ?? ""), quantity = Number(item?.quantity);
    if (!id || !Number.isInteger(quantity) || quantity < 1 || quantity > 999) throw new UserError("Giỏ hàng có sản phẩm không hợp lệ.");
    const key = JSON.stringify([id, variantId]);
    const existing = merged.get(key);
    if (existing) existing.quantity += quantity; else merged.set(key, { id, variantId, quantity });
  }
  return { requestId, name, phone, address, lat, lng, note, payment, expectedTotal: Number(body.expectedTotal), items: [...merged.values()] };
}

function priceItems(items, catalog) {
  return items.map(({ id, variantId, quantity }) => {
    const product = catalog.get(id);
    if (!product) throw new UserError("Có sản phẩm không còn bán. Vui lòng xoá khỏi giỏ hàng và thử lại.", 409);
    const variant = product.variants.find(entry => entry.id === variantId);
    if (!variant && (variantId || product.variants.length)) throw new UserError(`Vui lòng chọn lại phân loại cho "${product.name}".`, 409);
    const price = variant ? variant.price || product.price : product.price;
    if (!(price > 0)) throw new UserError(`"${product.name}" chưa có giá. Vui lòng liên hệ shop qua Zalo.`, 409);
    return { productId: id, variantId, quantity, price, name: product.name, color: variant?.color || "", size: variant?.size || "", stock: variant ? variant.stock : product.stock };
  });
}

// request_id is a random id known only to the buyer, so it also works as the key
// that lets a customer without an account open the order again.
async function createOrder(pool, getCatalog, body, user) {
  const order = parseOrder(body);
  const find = db => db.query("SELECT id, total FROM shop_orders WHERE request_id = $1", [order.requestId]).then(result => result.rows[0]);
  const reply = row => ({ id: Number(row.id), total: Number(row.total), key: order.requestId });
  const previous = await find(pool);
  if (previous) return reply(previous);

  const lines = priceItems(order.items, await getCatalog());
  const total = lines.reduce((sum, line) => sum + line.price * line.quantity, 0);
  if (order.expectedTotal !== total) throw new UserError("Giá vừa được cập nhật. Vui lòng tải lại trang, kiểm tra tổng tiền rồi đặt lại.", 409);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // One order at a time, so two customers cannot both take the last item
    await client.query("SELECT pg_advisory_xact_lock(733001)");
    const repeated = await find(client);
    if (repeated) { await client.query("ROLLBACK"); return reply(repeated); }
    for (const line of lines) {
      // Orders still marked "new" are not subtracted from the sheet yet
      const { rows } = await client.query(
        `SELECT coalesce(sum(i.quantity), 0)::int AS held FROM shop_order_items i JOIN shop_orders o ON o.id = i.order_id
         WHERE o.status = 'new' AND i.product_id = $1 AND i.variant_id = $2`, [line.productId, line.variantId]);
      const left = Math.max(0, line.stock - rows[0].held);
      if (line.quantity > left) {
        const label = [line.name, line.color, line.size].filter(Boolean).join(" · ");
        throw new UserError(left ? `"${label}" chỉ còn ${left} sản phẩm.` : `"${label}" đã hết hàng.`, 409);
      }
    }
    const { rows: [created] } = await client.query(
      "INSERT INTO shop_orders (request_id, name, phone, address, note, total, payment_method, user_id, lat, lng) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id, total",
      [order.requestId, order.name, order.phone, order.address, order.note, total, order.payment, user?.id || null, order.lat, order.lng]);
    for (const line of lines) {
      await client.query(
        "INSERT INTO shop_order_items (order_id, product_id, variant_id, name, color, size, price, quantity) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
        [created.id, line.productId, line.variantId, line.name, line.color, line.size, line.price, line.quantity]);
    }
    // Remember the first delivery details for the next order
    if (user) await client.query(`UPDATE shop_users SET phone = coalesce(nullif(phone, ''), $2), address = coalesce(nullif(address, ''), $3),
       lat = CASE WHEN address = '' THEN $4 ELSE lat END, lng = CASE WHEN address = '' THEN $5 ELSE lng END WHERE id = $1`, [user.id, order.phone, order.address, order.lat, order.lng]);
    await client.query("COMMIT");
    return reply(created);
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally { client.release(); }
}

const COLUMNS = `o.id::int, o.name, o.phone, o.address, o.lat, o.lng, o.note, o.total::float8 AS total, o.status, o.created_at,
  o.payment_method AS payment, o.paid_at IS NOT NULL AS paid, o.carrier, o.tracking_code, o.shipping_status, o.shipping_state,
  (SELECT json_agg(json_build_object('productId', i.product_id, 'variantId', i.variant_id, 'name', i.name, 'color', i.color,
     'size', i.size, 'price', i.price, 'quantity', i.quantity) ORDER BY i.id) FROM shop_order_items i WHERE i.order_id = o.id) AS items`;

function withShipping({ carrier, tracking_code: code, shipping_status: status, shipping_state: state, ...order }) {
  const shipping = describe(carrier, code, status);
  return { ...order, shipping: shipping && { ...shipping, problem: state === "problem" } };
}

async function listOrders(pool, status, before) {
  const { rows: orders } = await pool.query(
    `SELECT ${COLUMNS}, (SELECT email FROM shop_users u WHERE u.id = o.user_id) AS email
     FROM shop_orders o WHERE ($1::text IS NULL OR o.status = $1) AND ($2::bigint IS NULL OR o.id < $2) ORDER BY o.id DESC LIMIT 50`,
    [STATUSES.includes(status) ? status : null, /^\d{1,18}$/.test(before || "") ? before : null]);
  const { rows: counts } = await pool.query("SELECT status, count(*)::int AS count FROM shop_orders GROUP BY status");
  return { orders: orders.map(withShipping), counts: Object.fromEntries(counts.map(row => [row.status, row.count])) };
}

const listForUser = async (pool, userId) =>
  (await pool.query(`SELECT ${COLUMNS} FROM shop_orders o WHERE o.user_id = $1 ORDER BY o.id DESC LIMIT 100`, [userId])).rows.map(withShipping);

// The buyer is either the signed-in owner or someone holding the order key
const OWNED = "o.id = $1 AND (o.user_id = $2 OR o.request_id::text = $3)";
const owner = (id, key, user) => [id, user?.id || null, String(key || "").toLowerCase()];

async function readOrder(pool, id, key, user) {
  const { rows: [order] } = await pool.query(`SELECT ${COLUMNS} FROM shop_orders o WHERE ${OWNED}`, owner(id, key, user));
  if (!order) throw new UserError("Không tìm thấy đơn hàng.", 404);
  const due = order.payment === "bank" && !order.paid && order.status !== "cancelled";
  return { ...withShipping(order), transfer: due ? await transferInfo(order.id, order.total) : null };
}

async function cancelOrder(pool, id, key, user) {
  const { rowCount } = await pool.query(
    `UPDATE shop_orders o SET status = 'cancelled', updated_at = now() WHERE ${OWNED} AND o.status = 'new' AND o.paid_at IS NULL`, owner(id, key, user));
  if (!rowCount) throw new UserError("Đơn này không thể tự huỷ nữa. Vui lòng liên hệ shop.", 409);
}

async function updateOrder(pool, id, { status, paid }) {
  if (status === undefined && paid === undefined) throw new UserError("Không có gì để cập nhật.");
  if (status !== undefined && !STATUSES.includes(status)) throw new UserError("Trạng thái không hợp lệ.");
  if (paid !== undefined && typeof paid !== "boolean") throw new UserError("Trạng thái thanh toán không hợp lệ.");
  const { rowCount } = await pool.query(
    `UPDATE shop_orders SET status = coalesce($2, status), updated_at = now(),
       paid_at = CASE WHEN $3::boolean IS NULL THEN paid_at WHEN $3 THEN coalesce(paid_at, now()) END WHERE id = $1`,
    [id, status ?? null, paid ?? null]);
  if (!rowCount) throw new UserError("Không tìm thấy đơn hàng.", 404);
}

module.exports = { SCHEMA, createOrder, listOrders, listForUser, readOrder, cancelOrder, updateOrder };
