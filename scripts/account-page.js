(() => {
  "use strict";
  const { ready, call, el, onSubmit, itemList, shippingInfo, paymentLabel, page, money, STATUS } = window.SHOP;
  const $ = id => document.getElementById(id);
  const VIEWS = ["login", "register", "reset"];

  const goNext = () => {
    location.href = page(new URLSearchParams(location.search).get("next") === "payment" ? "payment.html" : "account.html");
  };
  function showView(name) {
    for (const view of VIEWS) $(`${view}View`).classList.toggle("d-none", view !== name);
    $(`${name}View`).querySelector("input").focus();
  }

  // Registration and password reset both start by emailing a code
  function codeFlow(purpose) {
    const form = $(`${purpose}Form`), rest = form.querySelector("[data-after-code]"), email = form.elements.email;
    const submit = form.querySelector("button[type=submit]"), resend = form.querySelector("[data-resend]");
    const label = submit.textContent;
    let sent = false;
    function setSent(value) {
      sent = value;
      rest.disabled = !value;
      rest.classList.toggle("d-none", !value);
      email.readOnly = value;
      submit.textContent = value ? label : "Gửi mã xác thực";
    }
    async function sendCode() {
      await call("auth/code", "POST", { purpose, email:email.value });
      setSent(true);
      form.querySelector("[data-sent]").textContent = purpose === "register"
        ? `Đã gửi email đến ${email.value}. Hãy kiểm tra cả mục Spam.`
        : `Nếu ${email.value} có tài khoản, mã đã được gửi. Hãy kiểm tra cả mục Spam.`;
      form.elements.code.focus();
    }
    setSent(false);
    onSubmit(form, async ({ confirm, ...fields }) => {
      if (!sent) return sendCode();
      if (form.elements.confirm && confirm !== fields.password) {
        form.elements.confirm.select();
        throw new Error("Mật khẩu nhập lại không khớp.");
      }
      await call(`auth/${purpose}`, "POST", { ...fields, email:email.value });
      goNext();
    });
    resend.onclick = async () => {
      resend.disabled = true;
      try { await sendCode(); } catch (error) { form.querySelector("[role=alert]").textContent = error.message; }
      setTimeout(() => { resend.disabled = false; }, 30000);
    };
    form.querySelector("[data-change-email]").onclick = () => { setSent(false); email.focus(); };
  }

  function orderCard(order) {
    const card = el("article", "border rounded-4 p-3 bg-white mb-3"), head = el("div", "d-flex justify-content-between flex-wrap gap-2 mb-2");
    head.append(el("strong", "", `Đơn #${order.id}`), el("span", "text-muted", new Date(order.created_at).toLocaleString("vi-VN")));
    const foot = el("div", "d-flex justify-content-between align-items-center flex-wrap gap-2");
    const link = el("a", "btn btn-outline-dark btn-sm rounded-pill", "Xem chi tiết");
    link.href = `${page("order.html")}?id=${order.id}`;
    foot.append(el("strong", "", money.format(order.total)), link);
    card.append(head, el("p", "mb-2", `${STATUS[order.status]} · ${paymentLabel(order)}`), shippingInfo(order), itemList(order.items), foot);
    return card;
  }
  async function showOrders() {
    try {
      const orders = await call("me/orders");
      $("orderList").replaceChildren(...(orders.length ? orders.map(orderCard) : [el("p", "text-muted", "Bạn chưa có đơn hàng nào.")]));
    } catch (error) { $("orderList").replaceChildren(el("p", "text-danger", error.message)); }
  }

  ready.then(config => {
    $("accountLoading").remove();
    if (!config) { $("accountOffline").classList.remove("d-none"); return; }
    if (config.user) {
      $("accountView").classList.remove("d-none");
      $("accountEmail").textContent = config.user.email;
      for (const name of ["name", "phone", "address", "lat", "lng"]) $("profileForm").elements[name].value = config.user[name] ?? "";
      const map = window.SHOP_MAP.attach($("profileForm"));
      onSubmit($("profileForm"), async (fields, message) => {
        const place = await map.coordinates();
        await call("me", "PATCH", { ...fields, ...place });
        message.textContent = place.lat ? "Đã lưu thông tin và toạ độ." : "Đã lưu thông tin. Chưa có toạ độ, hãy bấm lên bản đồ để ghim rồi lưu lại.";
      });
      onSubmit($("passwordForm"), async (fields, message) => { await call("me/password", "POST", fields); $("passwordForm").reset(); message.textContent = "Đã đổi mật khẩu."; });
      $("logoutButton").onclick = async () => { await call("auth/logout", "POST", {}); location.reload(); };
      showOrders();
      return;
    }
    onSubmit($("loginForm"), async fields => { await call("auth/login", "POST", fields); goNext(); });
    codeFlow("register");
    codeFlow("reset");
    if (!config.register) for (const purpose of ["register", "reset"]) {
      $(`${purpose}Form`).replaceWith(el("p", "text-dark", "Shop chưa bật gửi email xác thực. Vui lòng liên hệ shop qua Zalo 0862528119."));
    }
    document.querySelectorAll("[data-view]").forEach(button => { button.onclick = () => showView(button.dataset.view); });
    showView("login");
  });
})();
