"use strict";
// Admin editing of the product spreadsheet, through google-sheets-admin.gs
const { UserError } = require("./util");

const { SHEETS_SCRIPT_URL, SHEETS_SECRET } = process.env;
const sheetsEnabled = Boolean(SHEETS_SCRIPT_URL && SHEETS_SECRET);

const FIELDS = {
  products: { "Mã sản phẩm": "code", "Tên sản phẩm": "name", "Hình ảnh": "link", "Ảnh phụ": "links", "Mô tả": "text", "Phân loại": "text", TrangThai: "hidden" },
  variants: { "Mã biến thể": "code", "Mã sản phẩm": "code", "Màu sắc": "text", "Kích cỡ": "text", "Ảnh": "link", "Giá": "number", "Số lượng": "number", "Đã bán": "number", "Giảm giá": "percent", "Active (Bật / Tắt)": "switch" },
  discounts: { "Giảm giá %": "percent", "Mã sản phẩm, mã biến thể": "text", "Toàn sàn (Bật/ Tắt)": "switch" },
  promotions: { "Ảnh": "link", "Giảm": "percent", "Tiêu đề": "text", "Nội dung": "text", "Mã sale": "text" }
};

const isLink = value => /^https?:\/\/\S+$/i.test(value) || /^images\/[\w./-]+$/.test(value);

function cleanValue(name, kind, value) {
  if (kind === "switch") return value === true;
  if (kind === "number" || kind === "percent") {
    if (value === "" || value === null) return "";
    const number = Number(value);
    if (kind === "number" && !(Number.isSafeInteger(number) && number >= 0)) throw new UserError(`${name} phải là số nguyên từ 0 trở lên.`);
    if (kind === "percent" && !(number >= 0 && number <= 100)) throw new UserError(`${name} phải từ 0 đến 100.`);
    return number;
  }
  const text = String(value ?? "").replace(/\0/g, "").trim();
  if (text.length > 5000) throw new UserError(`${name} quá dài.`);
  if (kind === "code" && !/^[\p{L}\p{N}_-]{1,50}$/u.test(text)) throw new UserError(`${name} chỉ gồm chữ, số, gạch ngang và không có khoảng trắng.`);
  if (kind === "name" && !text) throw new UserError(`Vui lòng nhập ${name}.`);
  if (kind === "link" && text && !isLink(text)) throw new UserError(`${name} phải là đường link bắt đầu bằng https://`);
  if (kind === "links" && !text.split("|").map(link => link.trim()).filter(Boolean).every(isLink)) throw new UserError(`${name}: mỗi ảnh là một link https://, cách nhau bằng dấu |`);
  if (kind === "hidden" && text && text !== "Tạm ẩn") throw new UserError("Trạng thái không hợp lệ.");
  return text;
}

async function callScript(body) {
  if (!sheetsEnabled) throw new UserError("Chưa kết nối quyền ghi Google Sheets.", 503);
  let data;
  try {
    const response = await fetch(SHEETS_SCRIPT_URL, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, secret: SHEETS_SECRET }), signal: AbortSignal.timeout(40_000)
    });
    data = await response.json();
  } catch (error) {
    // Never log the request: it carries the secret
    console.error("sheets:", error.name);
    throw new UserError("Google Sheets không phản hồi đúng. Kiểm tra lại link Apps Script và quyền truy cập \"Anyone\".", 502);
  }
  if (data.error) throw new UserError(data.error, 409);
  return data;
}

const target = body => {
  if (!Object.hasOwn(FIELDS, body.sheet)) throw new UserError("Không có sheet này.");
  if (body.row && !(Number.isInteger(body.row) && Array.isArray(body.expected))) throw new UserError("Yêu cầu không hợp lệ.");
  return { sheet: body.sheet, row: body.row || null, expected: body.expected };
};

const readSheets = async () => (await callScript({ action: "read" })).sheets;

async function saveRow(body) {
  const place = target(body), fields = FIELDS[body.sheet], changes = {};
  for (const [name, value] of Object.entries(body.changes || {})) {
    if (!Object.hasOwn(fields, name)) throw new UserError(`Không được sửa cột ${name}.`);
    changes[name] = cleanValue(name, fields[name], value);
  }
  const needed = { products: ["Mã sản phẩm", "Tên sản phẩm"], variants: ["Mã biến thể", "Mã sản phẩm", "Giá", "Số lượng"], discounts: ["Giảm giá %"], promotions: ["Ảnh"] }[body.sheet];
  for (const name of needed) if (changes[name] === "" || (!place.row && changes[name] === undefined)) throw new UserError(`Vui lòng nhập ${name}.`);
  return callScript({ action: "save", ...place, changes });
}

async function deleteRow(body) {
  const place = target(body);
  if (!place.row) throw new UserError("Yêu cầu không hợp lệ.");
  return callScript({ action: "delete", ...place });
}

module.exports = { sheetsEnabled, readSheets, saveRow, deleteRow };
