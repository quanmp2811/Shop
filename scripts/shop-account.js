// Shared by every page: talks to the shop API, adds the account link and the chat box.
// GitHub Pages has no API, so there it adds nothing.
window.SHOP = (() => {
  "use strict";
  const root = new URL("../", document.currentScript.src);
  const page = name => new URL(`pages/${name}`, root).href;
  const money = new Intl.NumberFormat("vi-VN", { style:"currency", currency:"VND", maximumFractionDigits:0 });
  const STATUS = { new:"Chờ xác nhận", confirmed:"Đã xác nhận", shipping:"Đang giao", done:"Hoàn thành", cancelled:"Đã huỷ" };

  async function call(path, method = "GET", body) {
    let response, data;
    try {
      response = await fetch(new URL(`api/${path}`, root), {
        method, headers:body ? { "Content-Type":"application/json" } : {}, body:body ? JSON.stringify(body) : undefined
      });
      data = await response.json();
    } catch { throw new Error("Không kết nối được với shop. Vui lòng thử lại."); }
    if (!response.ok) throw Object.assign(new Error(data.error || "Có lỗi xảy ra."), { status:response.status });
    return data;
  }
  // Text always goes through textContent, never HTML
  function el(tag, className = "", text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  // Runs a form's action with the button disabled and shows any error under it
  function onSubmit(form, action) {
    form.addEventListener("submit", async event => {
      event.preventDefault();
      const button = form.querySelector("button[type=submit]"), message = form.querySelector("[role=alert]");
      button.disabled = true;
      message.textContent = "";
      try { await action(Object.fromEntries(new FormData(form)), message); }
      catch (error) { message.textContent = error.message; }
      finally { button.disabled = false; }
    });
  }
  function itemList(items) {
    const list = el("ul", "list-unstyled mb-2");
    for (const item of items || []) {
      const row = el("li", "d-flex justify-content-between gap-3 py-1");
      const label = [item.name, item.color, item.size].filter(Boolean).join(" · ");
      row.append(el("span", "", `${label} × ${item.quantity}`), el("span", "text-nowrap", money.format(item.price * item.quantity)));
      list.append(row);
    }
    return list;
  }
  function shippingInfo(order) {
    const info = el("p", "mb-2"), shipping = order.shipping;
    if (!shipping) return info;
    info.append(`${shipping.name}: ${shipping.code}${shipping.status ? ` · ${shipping.status}` : ""} `);
    const link = el("a", "text-nowrap", "Xem hành trình");
    link.href = shipping.url; link.target = "_blank"; link.rel = "noopener noreferrer";
    info.append(link);
    return info;
  }
  const paymentLabel = order => order.paid ? "Đã thanh toán" : order.payment === "bank" ? "Chờ chuyển khoản" : "Thanh toán khi nhận hàng";

  // null when there is no API
  const ready = call("config").catch(() => null);

  // An icon right after the cart, in both the desktop and the mobile header
  function addAccountLink(user) {
    const label = user ? "Tài khoản" : "Đăng nhập";
    const makeLink = className => {
      const link = el("a", `account-icon ${className}`);
      link.href = page("account.html");
      link.title = label;
      link.setAttribute("aria-label", label);
      link.innerHTML = '<svg width="30" height="30" aria-hidden="true"><use href="#user"></use></svg>';
      return link;
    };
    document.querySelector(".mobile-cart-link")?.after(makeLink("d-lg-none"));
    const cart = document.querySelector(".user-items .cart-count-link")?.closest("li");
    if (cart) { const item = el("li"); item.append(makeLink("")); cart.after(item); }
  }

  function addChat(config) {
    const toggle = el("button", "shop-chat-toggle", "Chat với shop"), badge = el("span", "shop-chat-badge d-none");
    toggle.type = "button";
    toggle.setAttribute("aria-expanded", "false");
    toggle.append(badge);
    const panel = el("section", "shop-chat-panel d-none");
    panel.setAttribute("aria-label", "Chat với shop");
    const head = el("div", "shop-chat-head"), close = el("button", "btn-close", undefined);
    close.type = "button";
    close.setAttribute("aria-label", "Đóng chat");
    head.append(el("strong", "", "Chat với An Nhi"), close);
    const log = el("div", "shop-chat-log");
    log.setAttribute("role", "log");
    panel.append(head, log);

    let last = 0, open = false, loading = false;
    const setBadge = count => { badge.textContent = count; badge.classList.toggle("d-none", !count); };
    async function load() {
      if (loading || !config.user) return;
      loading = true;
      try {
        for (const message of await call(`chat?after=${last}`)) {
          log.querySelector("[data-empty]")?.remove();
          const bubble = el("div", `shop-chat-bubble${message.fromShop ? "" : " mine"}`, message.body);
          bubble.title = new Date(message.createdAt).toLocaleString("vi-VN");
          log.append(bubble);
          log.scrollTop = log.scrollHeight;
          last = message.id;
        }
      } catch { /* the next poll tries again */ }
      finally { loading = false; }
    }
    if (config.user) {
      const hello = el("p", "text-muted small", "Bạn cần tư vấn gì? Shop sẽ trả lời tại đây.");
      hello.dataset.empty = "";
      log.append(hello);
      const form = el("form", "shop-chat-form"), input = el("input", "form-control"), button = el("button", "btn btn-primary", "Gửi"), error = el("p", "text-danger small m-0 px-2");
      input.name = "body"; input.maxLength = 1000; input.required = true; input.autocomplete = "off";
      input.setAttribute("aria-label", "Tin nhắn");
      button.type = "submit";
      error.setAttribute("role", "alert");
      form.append(input, button, error);
      onSubmit(form, async fields => { await call("chat", "POST", fields); form.reset(); await load(); input.focus(); });
      panel.append(form);
    } else {
      const prompt = el("p", "text-dark", "Đăng nhập để chat và xem lại tin nhắn cũ."), link = el("a", "btn btn-primary", "Đăng nhập");
      link.href = page("account.html");
      log.append(prompt, link);
    }
    function show(value) {
      open = value;
      panel.classList.toggle("d-none", !open);
      toggle.classList.toggle("d-none", open);
      toggle.setAttribute("aria-expanded", String(open));
      if (open) { setBadge(0); load(); (panel.querySelector("input") || close).focus(); } else toggle.focus();
    }
    toggle.onclick = () => show(true);
    close.onclick = () => show(false);
    document.body.append(toggle, panel);
    setBadge(config.unread);
    if (!config.user) return;
    setInterval(() => { if (open && !document.hidden) load(); }, 4000);
    setInterval(() => { if (!open && !document.hidden) call("config").then(data => { if (!open) setBadge(data.unread); }).catch(() => {}); }, 30000);
  }

  // The header exists once every deferred script has run
  const loaded = new Promise(resolve => { document.readyState === "complete" ? resolve() : document.addEventListener("DOMContentLoaded", resolve, { once:true }); });
  Promise.all([ready, loaded]).then(([config]) => { if (config) { addAccountLink(config.user); addChat(config); } });
  return { ready, call, el, onSubmit, itemList, shippingInfo, paymentLabel, page, money, STATUS };
})();
