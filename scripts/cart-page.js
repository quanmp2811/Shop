// Cart page: go to payment where the shop API exists, otherwise point to Zalo
window.SHOP.ready.then(config => {
  document.querySelector("#cartPayLink").classList.toggle("d-none", !config);
  document.querySelector("#cartContact").classList.toggle("d-none", Boolean(config));
  const refresh = () => document.querySelector("#cartPay").classList.toggle("d-none", !window.SHOP_CART.items().length);
  window.addEventListener("shopcart:change", refresh);
  refresh();
});
