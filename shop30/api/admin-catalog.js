// Product and discount tabs of the admin page. Uses el(), call() and json() from admin.html.
const CATALOG = {
  product: [
    ["Mã sản phẩm", "Mã sản phẩm", "code"], ["Tên sản phẩm", "Tên sản phẩm", "text"], ["Phân loại", "Phân loại (ví dụ: Quần áo/Bộ đồ)", "text"],
    ["Hình ảnh", "Link ảnh chính", "text"], ["Ảnh phụ", "Link ảnh phụ (cách nhau bằng dấu |)", "long"], ["Mô tả", "Mô tả", "long"]
  ],
  variant: [
    ["Mã biến thể", "Mã biến thể", "code"], ["Màu sắc", "Màu sắc", "text"], ["Kích cỡ", "Kích cỡ", "text"], ["Giá", "Giá gốc (đ)", "number"], ["Số lượng", "Tồn kho", "number"],
    ["Đã bán", "Đã bán", "number"], ["Giảm giá", "Giảm giá (%)", "percent"], ["Active (Bật / Tắt)", "Bật giảm giá", "switch"], ["Ảnh", "Link ảnh", "text"]
  ],
  discount: [["Giảm giá %", "Giảm giá (%)", "percent"], ["Mã sản phẩm, mã biến thể", "Áp dụng cho các mã (cách nhau bằng dấu phẩy)", "text"], ["Toàn sàn (Bật/ Tắt)", "Áp dụng toàn shop", "switch"]],
  promotion: [["Ảnh", "Link ảnh banner", "text"], ["Tiêu đề", "Tiêu đề", "text"], ["Nội dung", "Nội dung", "text"], ["Giảm", "Giảm giá (%)", "percent"], ["Mã sale", "Mã biến thể được giảm", "text"]]
};
let sheets = null, openProduct = "", productSearch = "";

const cell = (sheet, row, name) => row ? row.values[sheets[sheet].headers.indexOf(name)] ?? "" : "";
const plain = value => String(value).normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/gi, "d").toLowerCase().trim();
function shownValue(value, kind) {
  if (kind === "switch") return ["bat", "on", "true", "1", "co", "yes"].includes(plain(value));
  if (kind === "percent") {
    if (value === "") return "";
    if (typeof value === "number") return String(Math.round((value <= 1 ? value * 100 : value) * 100) / 100);
    return String(parseFloat(value.replace(",", ".")) || 0);
  }
  if (kind === "number") return typeof value === "number" ? String(value) : value.replace(/[^\d]/g, "");
  return String(value);
}

let fieldId = 0;
// A form for one sheet row; only the fields that were changed are sent
function rowForm(sheet, fields, row, { fixed = {}, canDelete = false, submitText = "Lưu" } = {}) {
  const form = el("form", undefined, "sheet-form"), inputs = [];
  for (const [name, label, kind] of fields) {
    const box = el("div", undefined, kind === "long" ? "wide" : kind === "switch" ? "check" : ""), title = el("label", label);
    const input = el(kind === "long" ? "textarea" : "input"), before = shownValue(cell(sheet, row, name), kind);
    input.id = title.htmlFor = `field${fieldId += 1}`;
    if (kind === "switch") { input.type = "checkbox"; input.checked = input.defaultChecked = before === true; }
    else {
      if (kind === "number" || kind === "percent") { input.type = "number"; input.min = 0; input.step = kind === "number" ? 1 : "any"; if (kind === "percent") input.max = 100; }
      if (kind === "long") input.rows = 3;
      input.defaultValue = input.value = before;
      if (kind === "code" && row) input.readOnly = true;
    }
    if (kind === "switch") box.append(input, title); else box.append(title, input);
    form.append(box);
    inputs.push({ name, kind, input, before });
  }
  const actions = el("div", undefined, "wide row"), save = el("button", submitText), status = el("span", "", "form-status");
  save.type = "submit";
  status.setAttribute("role", "status");
  actions.append(save, status);
  async function run(method, body) {
    for (const button of form.querySelectorAll("button")) button.disabled = true;
    status.textContent = "Đang lưu vào Google Sheets…";
    try {
      await call("/admin/catalog", json(method, { sheet, row:row?.row, expected:row?.values, ...body }));
      await loadCatalog();
      $("catalogMessage").textContent = "Đã lưu. Web sẽ cập nhật sau vài giây.";
    } catch (error) {
      status.textContent = error.message;
      for (const button of form.querySelectorAll("button")) button.disabled = false;
    }
  }
  form.onsubmit = event => {
    event.preventDefault();
    const changes = { ...(row ? {} : fixed) };
    for (const { name, kind, input, before } of inputs) {
      const now = kind === "switch" ? input.checked : input.value.trim();
      if (row ? now !== (typeof before === "string" ? before.trim() : before) : now !== "" && now !== false) changes[name] = now;
    }
    if (!Object.keys(changes).length) { status.textContent = "Chưa có thay đổi nào."; return; }
    run("POST", { changes });
  };
  if (canDelete && row) {
    const remove = el("button", "Xoá");
    remove.type = "button";
    remove.onclick = () => { if (confirm("Xoá dòng này khỏi Google Sheets?")) run("DELETE", {}); };
    actions.insertBefore(remove, status);
  }
  form.append(actions);
  return { form, run };
}

function addBlock(title, build) {
  const box = el("details", undefined, "sheet-card");
  box.append(el("summary", title), build().form);
  return box;
}

function productCard(row) {
  const code = String(cell("products", row, "Mã sản phẩm")), hidden = cell("products", row, "TrangThai") === "Tạm ẩn";
  const variants = sheets.variants.rows.filter(variant => String(cell("variants", variant, "Mã sản phẩm")) === code);
  const stock = variants.reduce((sum, variant) => sum + (Number(shownValue(cell("variants", variant, "Số lượng"), "number")) || 0), 0);
  const box = el("details", undefined, "sheet-card"), summary = el("summary");
  summary.append(el("strong", String(cell("products", row, "Tên sản phẩm")) || code), el("span", ` ${code} · ${variants.length} biến thể · tồn ${stock}${hidden ? " · ĐANG ẨN" : ""}`, "muted"));
  box.append(summary);
  // Forms are built when opened, so a long product list stays light
  const build = () => {
    if (box.childElementCount > 1) return;
    const product = rowForm("products", CATALOG.product, row, { submitText:"Lưu sản phẩm" });
    const toggle = el("button", hidden ? "Hiện lại trên web" : "Ẩn khỏi web");
    toggle.type = "button";
    toggle.onclick = () => product.run("POST", { changes:{ TrangThai:hidden ? "" : "Tạm ẩn" } });
    product.form.querySelector("button[type=submit]").after(toggle);
    box.append(product.form, el("h3", "Biến thể"));
    for (const variant of variants) box.append(rowForm("variants", CATALOG.variant, variant, { submitText:"Lưu biến thể" }).form);
    box.append(addBlock("Thêm biến thể", () => rowForm("variants", CATALOG.variant, null, { fixed:{ "Mã sản phẩm":code }, submitText:"Thêm biến thể" })));
  };
  box.addEventListener("toggle", event => {
    if (event.target !== box) return;
    if (box.open) { openProduct = code; build(); } else if (openProduct === code) openProduct = "";
  });
  if (openProduct === code) { build(); box.open = true; }
  return box;
}

function renderProducts() {
  const wanted = plain(productSearch);
  const rows = sheets.products.rows.filter(row => plain(`${cell("products", row, "Mã sản phẩm")} ${cell("products", row, "Tên sản phẩm")}`).includes(wanted));
  $("productList").replaceChildren(...(rows.length ? rows.map(productCard) : [el("p", "Không tìm thấy sản phẩm.", "muted")]));
}

function renderCatalog() {
  $("productAdd").replaceChildren(addBlock("Thêm sản phẩm", () => rowForm("products", CATALOG.product, null, { submitText:"Thêm sản phẩm" })));
  renderProducts();
  const list = (sheet, fields, addText) => {
    const cards = sheets[sheet].rows.map(row => { const box = el("div", undefined, "sheet-card"); box.append(rowForm(sheet, fields, row, { canDelete:true }).form); return box; });
    return [...(cards.length ? cards : [el("p", "Chưa có mục nào.", "muted")]), addBlock(addText, () => rowForm(sheet, fields, null, { submitText:"Thêm" }))];
  };
  $("discountList").replaceChildren(...list("discounts", CATALOG.discount, "Thêm giảm giá"));
  $("promotionList").replaceChildren(...list("promotions", CATALOG.promotion, "Thêm banner"));
}

async function loadCatalog() {
  $("catalogMessage").textContent = "Đang đọc Google Sheets…";
  try {
    sheets = await call("/admin/catalog");
    $("catalogMessage").textContent = "";
    renderCatalog();
  } catch (error) { $("catalogMessage").textContent = error.message; }
}
$("productSearch").oninput = event => { productSearch = event.target.value; if (sheets) renderProducts(); };
$("catalogReload").onclick = () => loadCatalog();
