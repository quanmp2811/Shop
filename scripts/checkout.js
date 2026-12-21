// Order form on the cart page. Shown only where the order API exists (sv1-gw);
// GitHub Pages has no API, so customers there are sent to Zalo.
(() => {
  "use strict";
  const api = new URL("../api/", document.currentScript.src);
  const box = document.querySelector("#checkout");
  const form = document.querySelector("#orderForm");
  const message = document.querySelector("#orderMessage");
  const submit = form.querySelector("button[type=submit]");
  let available = false, requestId = "", lastPayload = "";

  function newId() {
    // crypto.randomUUID needs HTTPS and the server is plain HTTP
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    const hex = [...bytes].map(byte => byte.toString(16).padStart(2, "0")).join("");
    return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
  }
  function refresh() {
    const hasItems = Boolean(window.SHOP_CART?.items().length);
    box.classList.toggle("d-none", !hasItems);
    form.classList.toggle("d-none", !available);
    document.querySelector("#orderContact").classList.toggle("d-none", available);
  }
  function showError(text) { message.textContent = text; }

  form.addEventListener("submit", async event => {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(form));
    const order = { ...fields, items:window.SHOP_CART.items(), expectedTotal:window.SHOP_CART.total() };
    // Same content keeps the same id, so a retry cannot create a second order
    const payload = JSON.stringify(order);
    if (payload !== lastPayload) { lastPayload = payload; requestId = newId(); }
    submit.disabled = true;
    showError("");
    try {
      const response = await fetch(new URL("orders", api), {
        method:"POST", headers:{ "Content-Type":"application/json" }, body:JSON.stringify({ ...order, requestId })
      });
      const data = await response.json();
      if (!response.ok) { showError(data.error); return; }
      const done = document.querySelector("#orderDone");
      done.textContent = `Đặt hàng thành công! Mã đơn của bạn là #${data.id}. Shop sẽ liên hệ để xác nhận.`;
      done.classList.remove("d-none");
      lastPayload = "";
      form.reset();
      window.SHOP_CART.clear();
      done.scrollIntoView({ block:"center" });
    } catch {
      showError("Không gửi được đơn. Vui lòng thử lại.");
    } finally { submit.disabled = false; }
  });

  window.addEventListener("shopcart:change", refresh);
  fetch(new URL("health", api)).then(response => { available = response.ok; }).catch(() => {}).finally(refresh);
})();
