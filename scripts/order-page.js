(() => {
  "use strict";
  const { ready, call, el, itemList, shippingInfo, paymentLabel, money, STATUS } = window.SHOP;
  const $ = id => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  const id = Number(params.get("id")) || 0, key = params.get("key") || "";
  const STEPS = ["new", "confirmed", "shipping", "done"];
  let shown = "";

  function render(order) {
    const signature = JSON.stringify(order);
    if (signature === shown) return;
    shown = signature;
    document.title = `Đơn #${order.id} - An Nhi`;
    $("orderTitle").textContent = `Đơn hàng #${order.id}`;
    $("orderDate").textContent = `Đặt lúc ${new Date(order.created_at).toLocaleString("vi-VN")}`;
    const current = STEPS.indexOf(order.status);
    $("orderSteps").replaceChildren(...(order.status === "cancelled"
      ? [el("li", "current", STATUS.cancelled)]
      : STEPS.map((step, index) => {
        const item = el("li", index < current ? "passed" : index === current ? "current" : "", STATUS[step]);
        if (index === current) item.setAttribute("aria-current", "step");
        return item;
      })));
    $("orderPayment").textContent = paymentLabel(order);
    $("orderShipping").classList.toggle("d-none", !order.shipping);
    $("orderShipping").replaceChildren(el("strong", "", "Vận chuyển"), shippingInfo(order));
    $("orderItems").replaceChildren(itemList(order.items));
    $("orderTotal").textContent = money.format(order.total);
    $("orderAddress").textContent = `${order.name} · ${order.phone} · ${order.address}`;
    if (order.lat !== null) {
      const pin = el("a", "text-nowrap", "Xem trên bản đồ");
      pin.href = `https://www.google.com/maps/search/?api=1&query=${order.lat},${order.lng}`; pin.target = "_blank"; pin.rel = "noopener noreferrer";
      $("orderAddress").append(" · ", pin);
    }
    $("orderNote").textContent = order.note ? `Ghi chú: ${order.note}` : "";
    $("orderTransfer").classList.toggle("d-none", !order.transfer);
    if (order.transfer) {
      $("transferQr").src = order.transfer.qr;
      $("transferBank").textContent = order.transfer.name;
      $("transferAccount").textContent = order.transfer.account;
      $("transferHolder").textContent = order.transfer.holder;
      $("transferAmount").textContent = money.format(order.total);
      $("transferContent").textContent = order.transfer.content;
    }
    $("cancelButton").classList.toggle("d-none", order.status !== "new" || order.paid);
    $("orderView").classList.remove("d-none");
  }
  const load = async () => render(await call(`orders/${id}${key ? `?key=${encodeURIComponent(key)}` : ""}`));

  $("cancelButton").onclick = async () => {
    if (!confirm("Bạn muốn huỷ đơn hàng này?")) return;
    $("orderMessage").textContent = "";
    try { await call(`orders/${id}/cancel`, "POST", { key }); await load(); }
    catch (error) { $("orderMessage").textContent = error.message; }
  };

  ready.then(async config => {
    try {
      if (!config) throw new Error("Trang này chưa dùng được ở đây. Vui lòng liên hệ shop qua Zalo 0862528119.");
      await load();
      $("orderNew").classList.toggle("d-none", !params.has("new"));
      // Keep the link itself: a guest needs it to come back to the order
      $("orderGuest").classList.toggle("d-none", Boolean(config.user) || !key);
      setInterval(() => { if (!document.hidden) load().catch(() => {}); }, 10000);
    } catch (error) {
      $("orderMessage").textContent = error.status === 404 ? "Không tìm thấy đơn hàng. Nếu đơn thuộc tài khoản của bạn, hãy đăng nhập trước." : error.message;
    } finally { $("orderLoading").remove(); }
  });
})();
