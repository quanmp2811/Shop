"use strict";
// Prices and stock from Google Sheets. The rules mirror readSheets() in
// scripts/store-data.js; catalog.test.js checks that both give the same result.
const fs = require("node:fs");
const vm = require("node:vm");

const CACHE_MS = 10_000;

const normalize = value => String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[đĐ]/g, "d").toLocaleLowerCase("vi").trim();
const splitIds = value => String(value ?? "").split(/[,/|\s]+/).map(id => id.trim()).filter(Boolean);
const isEnabled = value => ["bat", "on", "true", "1", "co", "yes"].includes(normalize(value));

function parseCsv(text) {
  const rows = [];
  let row = [], value = "", quoted = false;
  text = String(text || "").replace(/^\uFEFF/, "");
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quoted && char === '"' && text[i + 1] === '"') { value += '"'; i += 1; }
    else if (char === '"') quoted = !quoted;
    else if (char === "," && !quoted) { row.push(value); value = ""; }
    else if ((char === "\n" || char === "\r") && !quoted) {
      if (char === "\r" && text[i + 1] === "\n") i += 1;
      row.push(value); rows.push(row); row = []; value = "";
    } else value += char;
  }
  if (value || row.length) { row.push(value); rows.push(row); }
  while (rows.length && !rows[0].some(cell => cell.trim())) rows.shift();
  const headers = (rows.shift() || []).map(header => header.trim());
  return rows.filter(cells => cells.some(cell => cell.trim())).map(cells =>
    Object.fromEntries(headers.map((header, index) => [header, cells[index] ?? ""])));
}

function parsePrice(value) {
  return Number(String(value ?? "").replace(/[^\d,.-]/g, "").replace(/\./g, "").replace(",", ".")) || 0;
}

function parseDiscount(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return 0;
  const numeric = Number(raw.replace("%", "").replace(",", "."));
  if (!Number.isFinite(numeric)) return 0;
  const percent = raw.includes("%") ? numeric : (numeric > 0 && numeric < 1 ? numeric * 100 : numeric);
  return Math.min(100, Math.max(0, percent));
}

const discounted = (price, discount) => discount > 0 ? Math.round(price * (100 - discount) / 100) : price;
const raise = (map, id, discount) => map.set(id, Math.max(map.get(id) || 0, discount));

function buildCatalog(productRows, variantRows = [], promotionRows = [], discountRows = []) {
  const promotions = new Map(), configured = new Map();
  let storewide = 0;
  for (const row of promotionRows) {
    const discount = parseDiscount(row.Giam ?? row["Giảm"] ?? row["Giảm giá"]);
    for (const id of splitIds(row.MaSale ?? row["Mã sale"])) raise(promotions, id, discount);
  }
  for (const row of discountRows) {
    const discount = parseDiscount(row["Giảm giá %"] ?? row.GiamGia ?? row["Giảm giá"]);
    if (!discount) continue;
    if (isEnabled(row["Toàn sàn (Bật/ Tắt)"] ?? row["Toàn sàn"] ?? row.ToanSan)) storewide = Math.max(storewide, discount);
    for (const id of splitIds(row["Mã sản phẩm, mã biến thể"] ?? row.Ma ?? row.MaSale)) raise(configured, id, discount);
  }

  const variants = variantRows.filter(row => row["Mã biến thể"] && row["Mã sản phẩm"]).flatMap(row => {
    const sourceId = String(row["Mã biến thể"]), productId = String(row["Mã sản phẩm"]);
    const active = row.Active ?? row["Active (Bật / Tắt)"] ?? row["Active (Bật/Tắt)"];
    const own = isEnabled(active) ? parseDiscount(row.GiamGia ?? row["Giảm giá"]) : 0;
    const discount = Math.max(own, promotions.get(sourceId) || 0, configured.get(sourceId) || 0, configured.get(productId) || 0, storewide);
    const sizes = String(row["Kích cỡ"] ?? "").split(/[/|]+/).map(size => size.trim()).filter(Boolean);
    return (sizes.length ? sizes : [""]).map((size, index) => ({
      id: index ? `${sourceId}--size-${index + 1}` : sourceId,
      productId, size, color: String(row["Màu sắc"] || ""),
      price: discounted(parsePrice(row.Gia ?? row["Giá"]), discount),
      stock: Number(row["Số lượng"]) || 0
    }));
  });

  const products = new Map();
  productRows
    .filter(row => (row.MaSP || row.STT || row["Tên sản phẩm"]) && !["Tạm ẩn", "Ngừng bán"].includes(row.TrangThai))
    .forEach((row, index) => {
      const id = String(row.MaSP || row["Mã sản phẩm"] || row.STT || index + 1);
      if (products.has(id)) return; // the site also uses the first match
      const discount = Math.max(parseDiscount(row.GiamGia ?? row["Giảm giá"]), configured.get(id) || 0, storewide);
      const rawStock = row.TonKho ?? row["Số lượng"];
      const product = {
        id,
        name: String(row.TenSP || row["Tên sản phẩm"] || "Sản phẩm"),
        price: discounted(parsePrice(row.Gia ?? row["Giá"]), discount),
        stock: rawStock === undefined || rawStock === "" ? 999 : Number(rawStock) || 0,
        variants: variants.filter(variant => variant.productId === id)
      };
      if (product.variants.length) {
        const main = product.variants.find(variant => variant.stock > 0) || product.variants[0];
        product.price = main.price || product.price;
      }
      products.set(id, product);
    });
  return products;
}

function loadSheetConfig(file) {
  const sandbox = { window: {} };
  vm.runInNewContext(fs.readFileSync(file, "utf8"), sandbox);
  return sandbox.window.SHOP_GOOGLE_SHEETS;
}

function createCatalog(config) {
  const sheetId = String(config.spreadsheet).match(/\/spreadsheets\/d\/([\w-]+)/)?.[1] || config.spreadsheet;
  let cached = null, cachedAt = 0, pending = null;

  async function fetchSheet(gid, range) {
    const url = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(sheetId)}/gviz/tq?tqx=out:csv&gid=${encodeURIComponent(gid)}${range ? `&range=${encodeURIComponent(range)}` : ""}`;
    const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    // A private sheet answers 200 with a login page, so check the type as well
    if (!response.ok || !/csv/.test(response.headers.get("content-type") || "")) throw new Error(`Sheet gid=${gid}: HTTP ${response.status}`);
    return parseCsv(await response.text());
  }

  return async function getCatalog() {
    if (cached && Date.now() - cachedAt < CACHE_MS) return cached;
    pending ||= Promise.all([
      fetchSheet(config.sheetGid),
      fetchSheet(config.variantGid),
      fetchSheet(config.promotionGid, config.promotionRange || "A:E"),
      fetchSheet(config.discountGid)
    ]).then(rows => { cached = buildCatalog(...rows); cachedAt = Date.now(); return cached; })
      .finally(() => { pending = null; });
    return pending;
  };
}

module.exports = { parseCsv, buildCatalog, loadSheetConfig, createCatalog };
