(() => {
  "use strict";
  const { ready, call, el, onSubmit, itemList, page, money } = window.SHOP;
  const $ = id => document.getElementById(id);
  const form = $("paymentForm");
  let requestId = "", lastPayload = "", placed = false;

  function newId() {
    // crypto.randomUUID needs HTTPS and the server is plain HTTP
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    const hex = [...bytes].map(byte => byte.toString(16).padStart(2, "0")).join("");
    return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
  }
  let map = null;
  function renderSummary() {
    if (placed) return;
    const lines = window.SHOP_CART.lines();
    $("paymentEmpty").classList.toggle("d-none", lines.length > 0);
    $("paymentContent").classList.toggle("d-none", !lines.length);
    if (lines.length && !map) map = window.SHOP_MAP.attach(form);
    $("paymentItems").replaceChildren(itemList(lines));
    $("paymentTotal").textContent = money.format(window.SHOP_CART.total());
  }

  onSubmit(form, async fields => {
    const order = { ...fields, ...await map.coordinates(), items:window.SHOP_CART.items(), expectedTotal:window.SHOP_CART.total() };
    // Same content keeps the same id, so a retry cannot create a second order
    const payload = JSON.stringify(order);
    if (payload !== lastPayload) { lastPayload = payload; requestId = newId(); }
    const created = await call("orders", "POST", { ...order, requestId });
    placed = true;
    window.SHOP_CART.clear();
    location.replace(`${page("order.html")}?id=${created.id}&key=${created.key}&new=1`);
  });

  const products = new Promise(resolve => window.addEventListener("shopdata:ready", resolve, { once:true }));
  ready.then(config => {
    if (!config) {
      $("paymentLoading").remove();
      $("paymentOffline").classList.remove("d-none");
      return;
    }
    $("bankOption").classList.toggle("d-none", !config.bank);
    if (config.user) {
      for (const name of ["name", "phone", "address", "lat", "lng"]) form.elements[name].value = config.user[name] ?? "";
    } else $("paymentLogin").classList.remove("d-none");
    const slow = setTimeout(() => { $("paymentLoading").textContent = "Chưa tải được sản phẩm. Vui lòng tải lại trang."; }, 20000);
    products.then(() => {
      clearTimeout(slow);
      $("paymentLoading").remove();
      renderSummary();
      window.addEventListener("shopcart:change", () => queueMicrotask(renderSummary));
    });
  });
})();
