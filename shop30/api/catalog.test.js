"use strict";
// Runs the site's own readSheets() next to buildCatalog() and compares them.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { parseCsv, buildCatalog, loadSheetConfig } = require("./catalog");

const scripts = process.env.SITE_SCRIPTS || path.join(__dirname, "../../scripts");
const source = fs.readFileSync(path.join(scripts, "store-data.js"), "utf8");
function cut(from, to) {
  const start = source.indexOf(from), end = source.indexOf(to, start);
  assert(start >= 0 && end > start, from);
  return source.slice(start, end);
}

function siteCatalog(rows) {
  const context = { rows };
  vm.runInNewContext(`
    let products=[],categories=[],variants=[]; const MAIN_CATEGORIES=["Váy","Quần áo","Phụ kiện","Đồ chơi"];
    const collapseCategoriesToSelection=()=>{};
    ${cut("const normalizeSearch", "function wordSimilarity")}
    ${cut("function parsePrice", "function priceHtml")}
    ${cut("function parseSheetDate", "function card(")}
    readSheets(rows[0],[],rows[1],rows[2],rows[3]); result=JSON.stringify(products);`, context);
  return JSON.parse(context.result);
}

function compare(rows) {
  const ours = buildCatalog(...rows), seen = new Set();
  const pick = ({ id, price, stock, color, size }) => ({ id, price, stock, color, size });
  for (const product of siteCatalog(rows)) {
    if (seen.has(product.id)) continue;
    seen.add(product.id);
    const mine = ours.get(product.id);
    assert(mine, product.id);
    assert.strictEqual(mine.price, product.price, product.id);
    if (!product.variants.length) assert.strictEqual(mine.stock, product.stock, product.id);
    assert.deepStrictEqual(mine.variants.map(pick), product.variants.map(pick));
  }
  assert.strictEqual(ours.size, seen.size);
  return seen.size;
}

test("matches the site on discounts, sizes and hidden products", () => {
  const products = [
    { "Mã sản phẩm":"A", "Tên sản phẩm":"Áo", "Phân loại":"Áo" },
    { "Mã sản phẩm":"B", "Tên sản phẩm":"Mũ", "Giá":"99.000", "Số lượng":"3", "Giảm giá":"15%" },
    { "Mã sản phẩm":"C", "Tên sản phẩm":"Ẩn", "Giá":"1000", TrangThai:"Tạm ẩn" }
  ];
  const variants = [
    { "Mã biến thể":"A1", "Mã sản phẩm":"A", "Màu sắc":"Đỏ", "Kích cỡ":"80/90|100", "Giá":"150.000", "Số lượng":"0", "Giảm giá":"5,00%", "Active (Bật / Tắt)":"Bật " },
    { "Mã biến thể":"A2", "Mã sản phẩm":"A", "Kích cỡ":"", "Giá":"70000", "Số lượng":"2", "Giảm giá":"50%", "Active (Bật / Tắt)":"Tắt" }
  ];
  const promotions = [[], [{ "Giảm":"20%", "Mã sale":"A1, A2" }]];
  const discounts = [[], [{ "Giảm giá %":"10,00%", "Toàn sàn (Bật/ Tắt)":"bật" }], [{ "Giảm giá %":"0,3", "Mã sản phẩm, mã biến thể":"A|B" }]];
  for (const promotion of promotions) for (const discount of discounts) assert.strictEqual(compare([products, variants, promotion, discount]), 2);
});

test("matches the site on the live sheets", { skip: !process.env.LIVE_SHEETS }, async t => {
  const config = loadSheetConfig(path.join(scripts, "google-sheets-config.js"));
  const id = config.spreadsheet.match(/\/d\/([\w-]+)/)[1];
  const sheets = [[config.sheetGid], [config.variantGid], [config.promotionGid, "A:E"], [config.discountGid]];
  const rows = await Promise.all(sheets.map(async ([gid, range]) => {
    const response = await fetch(`https://docs.google.com/spreadsheets/d/${id}/gviz/tq?tqx=out:csv&gid=${gid}${range ? `&range=${range}` : ""}`);
    return parseCsv(await response.text());
  }));
  t.diagnostic(`live products compared: ${compare(rows)}`);
});
