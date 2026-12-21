/**
 * Lets the shop admin page (shop30) read and edit the product spreadsheet.
 * Use a separate project at script.google.com, deployed as a web app that runs
 * as you and is open to anyone. Every call must carry the secret below.
 */
const SECRET = '__SHEETS_SECRET__';
const SPREADSHEET_ID = '1cBp421Xd8vBzkjhtGDLQj7tR20boHXBcxQIfnhPbtsw';

const SHEETS = {
  products: { gid: 0, key: 'Mã sản phẩm', fields: {
    'Mã sản phẩm': 'text', 'Tên sản phẩm': 'text', 'Hình ảnh': 'text', 'Ảnh phụ': 'text', 'Mô tả': 'text', 'Phân loại': 'text', 'TrangThai': 'text' } },
  variants: { gid: 1270375648, key: 'Mã biến thể', created: 'Ngày đăng', fields: {
    'Mã biến thể': 'text', 'Mã sản phẩm': 'text', 'Màu sắc': 'text', 'Kích cỡ': 'text', 'Ảnh': 'text',
    'Giá': 'number', 'Số lượng': 'number', 'Đã bán': 'number', 'Giảm giá': 'percent', 'Active (Bật / Tắt)': 'switch' } },
  discounts: { gid: 1511096109, canDelete: true, fields: {
    'Giảm giá %': 'percent', 'Mã sản phẩm, mã biến thể': 'text', 'Toàn sàn (Bật/ Tắt)': 'switch' } },
  promotions: { gid: 77019081, canDelete: true, fields: {
    'Ảnh': 'text', 'Giảm': 'percent', 'Tiêu đề': 'text', 'Nội dung': 'text', 'Mã sale': 'text' } }
};

function doPost(e) {
  let result;
  const lock = LockService.getScriptLock();
  try {
    const request = JSON.parse(e.postData.contents);
    if (SECRET.length < 32 || request.secret !== SECRET) throw new Error('Sai mã bí mật kết nối Google Sheets.');
    lock.waitLock(20000);
    if (request.action === 'read') result = { sheets: readAll_() };
    else if (request.action === 'save') result = save_(request);
    else if (request.action === 'delete') result = remove_(request);
    else throw new Error('Yêu cầu không hợp lệ.');
    SpreadsheetApp.flush();
  } catch (error) {
    result = { error: String(error.message || error) };
  } finally {
    lock.releaseLock();
  }
  return ContentService.createTextOutput(JSON.stringify(result)).setMimeType(ContentService.MimeType.JSON);
}

function open_(name) {
  const config = Object.prototype.hasOwnProperty.call(SHEETS, name) && SHEETS[name];
  if (!config) throw new Error('Không có sheet này.');
  const sheet = SpreadsheetApp.openById(SPREADSHEET_ID).getSheets().filter(item => item.getSheetId() === config.gid)[0];
  if (!sheet) throw new Error('Không tìm thấy sheet ' + name + ' trong bảng tính.');
  const range = sheet.getDataRange(), raw = range.getValues(), shown = range.getDisplayValues();
  // Numbers stay numbers; dates and text are used as displayed
  const cells = raw.map((row, r) => row.map((value, c) => typeof value === 'number' ? value : shown[r][c]));
  const top = cells.findIndex(row => row.some(value => String(value).trim()));
  const headers = top < 0 ? [] : cells[top].map(value => String(value).trim());
  return { config, sheet, cells, top, headers };
}

function rowsOf_(table) {
  const columns = Object.keys(table.config.fields).map(name => table.headers.indexOf(name)).filter(index => index >= 0);
  const used = table.config.key ? [table.headers.indexOf(table.config.key)] : columns;
  return table.cells.map((values, index) => ({ row: index + 1, values: values }))
    .filter(item => item.row > table.top + 1 && used.some(column => String(item.values[column]).trim()));
}

function readAll_() {
  const sheets = {};
  Object.keys(SHEETS).forEach(name => {
    const table = open_(name);
    sheets[name] = { headers: table.headers, rows: rowsOf_(table) };
  });
  return sheets;
}

// The sheet may have been edited by hand since the admin page loaded it
function checkUnchanged_(table, request) {
  const current = table.cells[request.row - 1];
  if (!(request.row > table.top + 1) || !current || JSON.stringify(current) !== JSON.stringify(request.expected)) {
    throw new Error('Dòng này vừa được sửa trong Google Sheets. Hãy tải lại rồi thử lại.');
  }
}

function save_(request) {
  const table = open_(request.sheet), config = table.config, sheet = table.sheet, rows = rowsOf_(table);
  const names = Object.keys(request.changes || {});
  names.forEach(name => { if (!config.fields[name]) throw new Error('Không được sửa cột ' + name + '.'); });
  if (!names.length) throw new Error('Không có gì để lưu.');

  let target = request.row;
  if (target) {
    checkUnchanged_(table, request);
    if (config.key && names.indexOf(config.key) >= 0) throw new Error('Không thể đổi mã.');
  } else {
    if (config.key) {
      const column = table.headers.indexOf(config.key), code = String(request.changes[config.key] || '').trim();
      if (!code) throw new Error('Thiếu ' + config.key + '.');
      if (rows.some(item => String(item.values[column]).trim().toLowerCase() === code.toLowerCase())) throw new Error('Mã ' + code + ' đã tồn tại.');
    }
    const last = rows.length ? rows[rows.length - 1].row : table.top + 1;
    target = last + 1;
    if (target > sheet.getMaxRows()) sheet.insertRowAfter(last);
    if (rows.length) {
      sheet.getRange(last, 1, 1, table.headers.length).copyTo(sheet.getRange(target, 1, 1, table.headers.length), SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false);
    }
  }

  names.forEach(name => {
    let column = table.headers.indexOf(name);
    if (column < 0) {
      if (name !== 'TrangThai') throw new Error('Sheet thiếu cột ' + name + '.');
      column = table.headers.indexOf('');
      // A column without a heading may still hold notes, so only use an empty one
      while (column >= 0 && table.cells.some(row => String(row[column]).trim())) column = table.headers.indexOf('', column + 1);
      if (column < 0) { column = table.headers.length; if (column >= sheet.getMaxColumns()) sheet.insertColumnAfter(column); }
      sheet.getRange(table.top + 1, column + 1).setValue(name);
      table.headers[column] = name;
    }
    write_(sheet.getRange(target, column + 1), request.changes[name], config.fields[name], rows.map(item => item.values[column]));
  });
  if (!request.row && config.created) {
    const column = table.headers.indexOf(config.created);
    if (column >= 0) sheet.getRange(target, column + 1).setNumberFormat('dd/MM/yyyy H:mm:ss').setValue(new Date());
  }
  return { row: target };
}

function remove_(request) {
  const table = open_(request.sheet);
  if (!table.config.canDelete) throw new Error('Không được xoá dòng ở sheet này.');
  checkUnchanged_(table, request);
  // Clear instead of deleting: a sheet must keep at least one row under its header
  if (rowsOf_(table).length > 1) table.sheet.deleteRow(request.row);
  else table.sheet.getRange(request.row, 1, 1, table.headers.length).clearContent();
  return { deleted: true };
}

// Google's CSV export drops cells whose type differs from the rest of the column,
// so every value is written with the type its column already uses.
function write_(cell, value, kind, column) {
  const filled = column.filter(item => item !== undefined && String(item).trim() !== '');
  const numbers = filled.filter(item => typeof item === 'number').length;
  const isNumeric = filled.length ? numbers * 2 > filled.length : kind === 'number' || kind === 'percent';
  if (value === null || value === '') { cell.setValue(''); return; }
  if (kind === 'switch') {
    const wanted = value ? 'bật' : 'tắt';
    const rule = cell.getDataValidation(), options = rule ? rule.getCriteriaValues()[0] : null;
    const known = (Array.isArray(options) ? options : []).concat(filled);
    const match = known.filter(item => String(item).trim().toLowerCase() === wanted)[0];
    cell.setValue(match || (value ? 'Bật' : 'Tắt'));
  } else if (kind === 'percent') {
    if (isNumeric) cell.setNumberFormat('0.00%').setValue(Number(value) / 100);
    else cell.setNumberFormat('@').setValue(String(value).replace('.', ',') + '%');
  } else if (kind === 'number') {
    if (isNumeric) cell.setValue(Number(value));
    else cell.setNumberFormat('@').setValue(String(value));
  } else if (isNumeric && /^\d+$/.test(value) && String(Number(value)) === String(value)) {
    cell.setValue(Number(value));
  } else {
    // Plain text, so "3/4" does not become a date and "=..." does not become a formula
    cell.setNumberFormat('@').setValue(String(value));
  }
}
