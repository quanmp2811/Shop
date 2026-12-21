"use strict";
// Shipment tracking. GHN and GHTK are polled through their APIs when a token is set:
//   https://developer.ghn.vn/en/docs/order/info
//   https://api.ghtk.vn/en/docs/submit-order/tracking-status
// The other carriers have no open API, so customers follow the link instead.
const { UserError } = require("./util");

const { GHN_TOKEN, GHN_SHOP_ID, GHTK_TOKEN, GHTK_PARTNER_CODE } = process.env;
const GHN_URL = process.env.GHN_URL || "https://online-gateway.ghn.vn";
const GHTK_URL = process.env.GHTK_URL || "https://services.giaohangtietkiem.vn";
const POLL_MS = 10 * 60_000;

const CARRIERS = {
  ghn: { name: "GHN", link: code => `https://donhang.ghn.vn/?order_code=${code}`, check: GHN_TOKEN && GHN_SHOP_ID ? checkGhn : null },
  ghtk: { name: "GHTK", link: code => `https://i.ghtk.vn/${code}`, check: GHTK_TOKEN ? checkGhtk : null },
  viettel: { name: "Viettel Post", link: () => "https://viettelpost.vn/tra-cuu-hanh-trinh-don/" },
  jt: { name: "J&T Express", link: code => `https://jtexpress.vn/vi/tracking?type=track&billcode=${code}` },
  spx: { name: "SPX Express", link: code => `https://spx.vn/track?${code}` }
};

// state: "waiting" (not picked up), "transit", "done", "problem" (the shop has to look at it)
const GHN_STATUS = {
  ready_to_pick: ["Chờ lấy hàng", "waiting"], picking: ["Đang đến lấy hàng", "waiting"], money_collect_picking: ["Đang thu tiền khi lấy hàng", "waiting"],
  picked: ["Đã lấy hàng", "transit"], storing: ["Đang ở kho GHN", "transit"], sorting: ["Đang phân loại", "transit"], transporting: ["Đang luân chuyển", "transit"],
  delivering: ["Đang giao hàng", "transit"], money_collect_delivering: ["Đang thu tiền người nhận", "transit"], delivered: ["Giao thành công", "done"],
  delivery_fail: ["Giao chưa thành công", "problem"], waiting_to_return: ["Chờ hoàn hàng", "problem"], return: ["Yêu cầu hoàn hàng", "problem"],
  return_transporting: ["Đang hoàn hàng", "problem"], return_sorting: ["Đang hoàn hàng", "problem"], returning: ["Đang trả về shop", "problem"],
  return_fail: ["Hoàn hàng chưa thành công", "problem"], returned: ["Đã trả về shop", "problem"], cancel: ["Đã huỷ vận đơn", "problem"],
  exception: ["Cần GHN xử lý", "problem"], lost: ["Thất lạc", "problem"], damage: ["Hư hỏng", "problem"], scrap: ["Đã tiêu huỷ", "problem"]
};
const GHTK_STATUS = {
  "-1": ["Đã huỷ vận đơn", "problem"], 1: ["Chưa tiếp nhận", "waiting"], 2: ["Đã tiếp nhận", "waiting"], 3: ["Đã lấy hàng", "transit"], 4: ["Đang giao hàng", "transit"],
  5: ["Giao thành công", "done"], 6: ["Giao thành công, đã đối soát", "done"], 7: ["Không lấy được hàng", "problem"], 8: ["Hoãn lấy hàng", "waiting"],
  9: ["Không giao được hàng", "problem"], 10: ["Hoãn giao hàng", "transit"], 11: ["Đã đối soát trả hàng", "problem"], 12: ["Đang lấy hàng", "waiting"], 13: ["Đơn bồi hoàn", "problem"],
  20: ["Đang trả về shop", "problem"], 21: ["Đã trả về shop", "problem"], 123: ["Shipper báo đã lấy hàng", "transit"], 127: ["Shipper báo không lấy được hàng", "problem"],
  128: ["Shipper báo hoãn lấy hàng", "waiting"], 45: ["Shipper báo đã giao hàng", "transit"], 49: ["Shipper báo không giao được", "problem"], 410: ["Shipper báo hoãn giao hàng", "transit"]
};

async function getJson(name, url, headers) {
  let response, data;
  try {
    response = await fetch(url, { headers, signal: AbortSignal.timeout(15_000) });
    data = await response.json();
  } catch { throw new UserError(`${name} không phản hồi. Vui lòng thử lại sau.`, 502); }
  return { ok: response.ok, status: response.status, data };
}
const refused = (name, status) => new UserError(status === 401 || status === 403
  ? `${name} từ chối token. Kiểm tra lại cấu hình.` : `${name} không tìm thấy mã vận đơn này.`, 409);

async function checkGhn(code) {
  const { ok, status, data } = await getJson("GHN", `${GHN_URL}/shiip/public-api/v2/shipping-order/detail?order_code=${encodeURIComponent(code)}`, { Token: GHN_TOKEN, ShopId: GHN_SHOP_ID });
  if (!ok || !data?.data?.status) throw refused("GHN", status);
  const [label, state] = GHN_STATUS[data.data.status] || [data.data.status, "transit"];
  return { label, state };
}

async function checkGhtk(code) {
  const headers = { Token: GHTK_TOKEN, ...(GHTK_PARTNER_CODE ? { "X-Client-Source": GHTK_PARTNER_CODE } : {}) };
  const { ok, status, data } = await getJson("GHTK", `${GHTK_URL}/services/shipment/v2/${encodeURIComponent(code)}`, headers);
  if (!ok || !data?.success || !data.order) throw refused("GHTK", status);
  const [label, state] = GHTK_STATUS[data.order.status] || [data.order.status_text || `Mã ${data.order.status}`, "transit"];
  return { label, state };
}

function describe(carrier, code, status) {
  if (!CARRIERS[carrier] || !code) return null;
  return { carrier, name: CARRIERS[carrier].name, code, status: status || "", url: CARRIERS[carrier].link(encodeURIComponent(code)), auto: Boolean(CARRIERS[carrier].check) };
}

// Moves the order forward only; a problem is shown but never cancels the order
async function refresh(pool, order) {
  const { label, state } = await CARRIERS[order.carrier].check(order.tracking_code);
  await pool.query(
    `UPDATE shop_orders SET shipping_status = $3, shipping_state = $4, updated_at = now(),
       status = CASE WHEN $4 = 'done' AND status IN ('new','confirmed','shipping') THEN 'done'
                     WHEN $4 = 'transit' AND status IN ('new','confirmed') THEN 'shipping' ELSE status END
     WHERE id = $1 AND tracking_code = $2`, [order.id, order.tracking_code, label, state]);
}

const find = async (pool, id) => {
  const { rows: [order] } = await pool.query("SELECT id, carrier, tracking_code FROM shop_orders WHERE id = $1", [id]);
  if (!order) throw new UserError("Không tìm thấy đơn hàng.", 404);
  return order;
};

async function setShipping(pool, id, body) {
  const code = String(body.code ?? "").trim(), carrier = String(body.carrier ?? "");
  if (code && !Object.hasOwn(CARRIERS, carrier)) throw new UserError("Vui lòng chọn hãng vận chuyển.");
  if (code && !/^[A-Za-z0-9._-]{4,40}$/.test(code)) throw new UserError("Mã vận đơn không hợp lệ.");
  await find(pool, id);
  await pool.query("UPDATE shop_orders SET carrier = $2, tracking_code = $3, shipping_status = '', shipping_state = '', updated_at = now() WHERE id = $1",
    [id, code ? carrier : "", code]);
  // The code is saved either way; a carrier that is slow to register it is asked again later
  if (code && CARRIERS[carrier].check) {
    try { await refresh(pool, { id, carrier, tracking_code: code }); }
    catch (error) { if (error instanceof UserError) return { warning: `Đã lưu mã. ${error.message}` }; throw error; }
  }
  return {};
}

async function refreshNow(pool, id) {
  const order = await find(pool, id);
  if (!CARRIERS[order.carrier]?.check) throw new UserError("Hãng này chưa kết nối API.");
  await refresh(pool, order);
}

let polling = false;
async function poll(pool) {
  const active = Object.keys(CARRIERS).filter(key => CARRIERS[key].check);
  if (polling || !active.length) return;
  polling = true;
  try {
    const { rows } = await pool.query(
      `SELECT id, carrier, tracking_code FROM shop_orders WHERE carrier = ANY($1) AND tracking_code <> '' AND status IN ('new','confirmed','shipping')
       AND created_at > now() - interval '60 days' ORDER BY updated_at LIMIT 200`, [active]);
    for (const order of rows) {
      await refresh(pool, order).catch(error => console.error(`shipping #${order.id}:`, error.message));
      await new Promise(resolve => setTimeout(resolve, 300));
    }
  } finally { polling = false; }
}
const startPolling = pool => setInterval(() => poll(pool).catch(error => console.error("shipping:", error.message)), Number(process.env.SHIPPING_POLL_MS) || POLL_MS).unref();

const carrierList = () => Object.entries(CARRIERS).map(([id, carrier]) => ({ id, name: carrier.name, auto: Boolean(carrier.check) }));

module.exports = { describe, setShipping, refreshNow, startPolling, carrierList };
