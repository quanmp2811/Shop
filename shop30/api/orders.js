"use strict";
const STATUSES = ["new", "confirmed", "shipping", "done", "cancelled"];

class UserError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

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
CREATE INDEX IF NOT EXISTS shop_order_items_order_idx ON shop_order_items(order_id);
CREATE INDEX IF NOT EXISTS shop_orders_status_idx ON shop_orders(status, id DESC);
`;

function text(value, label, max, required = true) {
  const result = typeof value === "string" ? value.replace(/\0/g, "").trim() : "";
  if (required && !result) throw new UserError(`Vui lòng nhập ${label}.`);
  if (result.length > max) throw new UserError(`Phần ${label} quá dài (tối đa ${max} ký tự).`);
  return result;
}

function parseOrder(body) {
  if (!body || typeof body !== "object") throw new UserError("Dữ liệu đơn hàng không hợp lệ.");
  const requestId = String(body.requestId || "");
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(requestId)) throw new UserError("Dữ liệu đơn hàng không hợp lệ.");
  const name = text(body.name, "họ tên", 100);
  const phone = text(body.phone, "số điện thoại", 30).replace(/[\s.()-]/g, "").replace(/^\+?84(?=\d{9}$)/, "0");
  if (!/^0\d{9}$/.test(phone)) throw new UserError("Số điện thoại không hợp lệ.");
  const address = text(body.address, "địa chỉ", 300);
  const note = text(body.note, "ghi chú", 500, false);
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
  return { requestId, name, phone, address, note, expectedTotal: Number(body.expectedTotal), items: [...merged.values()] };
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

async function createOrder(pool, getCatalog, body) {
  const order = parseOrder(body);
  const find = db => db.query("SELECT id, total FROM shop_orders WHERE request_id = $1", [order.requestId]).then(result => result.rows[0]);
  const previous = await find(pool);
  if (previous) return previous;

  const lines = priceItems(order.items, await getCatalog());
  const total = lines.reduce((sum, line) => sum + line.price * line.quantity, 0);
  if (order.expectedTotal !== total) throw new UserError("Giá vừa được cập nhật. Vui lòng tải lại trang, kiểm tra tổng tiền rồi đặt lại.", 409);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // One order at a time, so two customers cannot both take the last item
    await client.query("SELECT pg_advisory_xact_lock(733001)");
    const repeated = await find(client);
    if (repeated) { await client.query("ROLLBACK"); return repeated; }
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
      "INSERT INTO shop_orders (request_id, name, phone, address, note, total) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, total",
      [order.requestId, order.name, order.phone, order.address, order.note, total]);
    for (const line of lines) {
      await client.query(
        "INSERT INTO shop_order_items (order_id, product_id, variant_id, name, color, size, price, quantity) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
        [created.id, line.productId, line.variantId, line.name, line.color, line.size, line.price, line.quantity]);
    }
    await client.query("COMMIT");
    return created;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally { client.release(); }
}

async function listOrders(pool, status, before) {
  const { rows: orders } = await pool.query(
    `SELECT o.id, o.name, o.phone, o.address, o.note, o.total, o.status, o.created_at,
       (SELECT json_agg(json_build_object('productId', i.product_id, 'variantId', i.variant_id, 'name', i.name, 'color', i.color,
          'size', i.size, 'price', i.price, 'quantity', i.quantity) ORDER BY i.id) FROM shop_order_items i WHERE i.order_id = o.id) AS items
     FROM shop_orders o WHERE ($1::text IS NULL OR o.status = $1) AND ($2::bigint IS NULL OR o.id < $2) ORDER BY o.id DESC LIMIT 50`,
    [STATUSES.includes(status) ? status : null, /^\d{1,18}$/.test(before || "") ? before : null]);
  const { rows: counts } = await pool.query("SELECT status, count(*)::int AS count FROM shop_orders GROUP BY status");
  return { orders, counts: Object.fromEntries(counts.map(row => [row.status, row.count])) };
}

async function setStatus(pool, id, status) {
  if (!STATUSES.includes(status)) throw new UserError("Trạng thái không hợp lệ.");
  const { rowCount } = await pool.query("UPDATE shop_orders SET status = $2, updated_at = now() WHERE id = $1", [id, status]);
  if (!rowCount) throw new UserError("Không tìm thấy đơn hàng.", 404);
}

module.exports = { SCHEMA, UserError, createOrder, listOrders, setStatus };
