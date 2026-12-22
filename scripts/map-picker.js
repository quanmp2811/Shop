// Delivery pin on an address form: fills the hidden lat/lng fields from an OpenStreetMap map.
// The map follows the typed address, looked up with OpenStreetMap's Nominatim service.
window.SHOP_MAP = (() => {
  "use strict";
  const { el } = window.SHOP;
  const VIETNAM = [16.2, 106.8];
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  const here = document.currentScript.src;

  // OpenFreeMap: free modern map drawn from OpenStreetMap data, no key needed.
  // Its drawing library is large, so it loads only when a map is shown.
  const STYLE = "https://tiles.openfreemap.org/styles/liberty";
  function loadFile(name) {
    return new Promise((resolve, reject) => {
      const css = name.endsWith(".css"), node = document.createElement(css ? "link" : "script");
      if (css) { node.rel = "stylesheet"; node.href = new URL(`../styles/${name}?v=5.24.2`, here); }
      else { node.src = new URL(`${name}?v=5.24.2`, here); node.async = false; }
      node.onload = resolve; node.onerror = reject;
      document.head.append(node);
    });
  }
  let modern = null;
  function modernMap() {
    const probe = document.createElement("canvas");
    if (!probe.getContext("webgl2") && !probe.getContext("webgl")) return Promise.reject(new Error("no WebGL"));
    return modern ??= Promise.all([
      fetch(STYLE, { signal:AbortSignal.timeout(8000) }).then(response => { if (!response.ok) throw new Error(); return response.json(); }),
      loadFile("maplibre-gl.css"), loadFile("maplibre-gl.js").then(() => loadFile("leaflet-maplibre-gl.js"))
    ]).then(([style]) => {
      // The style prefers English names; Vietnamese ones read better here
      for (const layer of style.layers) {
        if (JSON.stringify(layer.layout?.["text-field"] || "").includes("name_en")) layer.layout["text-field"] = ["coalesce", ["get", "name"], ["get", "name_en"]];
      }
      return style;
    });
  }
  // The old OpenStreetMap map stays as the fallback
  function addBaseMap(map, canvas) {
    const classic = () => {
      // The pages hide their address from other sites; OpenStreetMap needs at least the site name
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom:19, referrerPolicy:"origin", attribution:'&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
      }).on("load", () => { canvas.dataset.base = "osm"; }).addTo(map);
    };
    modernMap().then(style => {
      const layer = L.maplibreGL({ style, attributionControl:{ customAttribution:'<a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> &copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>' } }).addTo(map);
      const drawn = layer.getMaplibreMap();
      const broken = setTimeout(() => { layer.remove(); classic(); }, 10000);
      drawn.once("load", () => { clearTimeout(broken); canvas.dataset.base = "openfreemap"; });
    }).catch(classic);
  }

  // Browsers share the position only over HTTPS, so the HTTP site hands the cart and the
  // half-filled form to its HTTPS twin. The part after # never leaves the browser.
  const MOVE = "#dinh-vi=", CART_KEY = "shopCart", DRAFT = ["name", "phone", "address", "note"];
  let draft = null;
  if (location.hash.startsWith(MOVE)) {
    try {
      const moved = JSON.parse(decodeURIComponent(location.hash.slice(MOVE.length)));
      if (moved.cart && !JSON.parse(localStorage.getItem(CART_KEY) || "[]").length) localStorage.setItem(CART_KEY, moved.cart);
      draft = moved.form || {};
    } catch {}
    history.replaceState(null, "", location.pathname + location.search);
  }
  function moveToHttps(form) {
    if (!confirm("Định vị cần kết nối HTTPS. Trang sẽ chuyển sang HTTPS, thông tin đang nhập được giữ lại.\n\nLần đầu trình duyệt có thể cảnh báo chứng chỉ: chọn Nâng cao, rồi Tiếp tục.")) return;
    const values = Object.fromEntries(DRAFT.filter(name => form.elements[name]).map(name => [name, form.elements[name].value]));
    const moved = { cart:localStorage.getItem(CART_KEY), form:values };
    location.href = `https://${location.hostname}${location.pathname}${location.search}${MOVE}${encodeURIComponent(JSON.stringify(moved))}`;
  }

  // Nominatim finds nothing when one detail is unknown to it, so try the whole
  // address first, then drop the house number, then the smaller areas one by one.
  function searchSteps(address) {
    const tidy = text => text.replace(/\s+/g, " ").replace(/^[\s,.-]+|[\s,.-]+$/g, "");
    const street = tidy(address
      .replace(/(^|[\s,])(số nhà|số|sn|ngõ|ngách|hẻm|kiệt|thôn|tổ|ấp|xóm|đội|khu phố|kp)\.?\s*\d[^\s,]*/giu, "$1")
      .replace(/^[\s,]*\d[^\s,]*/u, ""));
    const plain = tidy(street.replace(/(^|[\s,])(xã|phường|thị trấn|thị xã|huyện|quận(?!\s*\d)|tỉnh|thành phố|tp\.?)\s+/giu, "$1"));
    const parts = plain.split(",").map(tidy).filter(Boolean), steps = [tidy(address), street];
    if (parts.length > 1) for (let index = 0; index < parts.length; index += 1) steps.push(parts.slice(index).join(", "));
    else { const words = plain.split(" "); steps.push(plain); for (const count of [4, 2]) if (words.length > count) steps.push(words.slice(-count).join(" ")); }
    const unique = [...new Set(steps)].filter(step => step.length > 2);
    return (unique.length > 6 ? [...unique.slice(0, 4), ...unique.slice(-2)] : unique).map(query => ({ query, exact:query === steps[0] || query === street }));
  }

  // Call once the form is visible: Leaflet needs the real size of its box
  function attach(form) {
    const box = form.querySelector("[data-map]"), { lat, lng, address } = form.elements;
    const canvas = el("div", "address-map"), tools = el("div", "d-flex flex-wrap gap-2 mb-2");
    const locate = el("button", "btn btn-outline-dark btn-sm rounded-pill", "Định vị tôi");
    const clear = el("button", "btn btn-outline-dark btn-sm rounded-pill", "Xoá ghim");
    const status = el("p", "small mt-2 mb-0");
    for (const button of [locate, clear]) button.type = "button";
    status.setAttribute("role", "status");
    canvas.setAttribute("aria-label", "Bản đồ chọn vị trí giao hàng");
    tools.append(locate, clear);
    box.replaceChildren(tools, canvas, status);

    const map = L.map(canvas, { scrollWheelZoom:false });
    addBaseMap(map, canvas);
    const icon = L.divIcon({ className:"address-pin-box", html:'<span class="address-pin"></span>', iconSize:[28, 28], iconAnchor:[14, 34] });
    let marker = null, byHand = false;

    function setPin(point, zoom) {
      if (!point) {
        marker?.remove();
        marker = null;
        lat.value = lng.value = "";
        status.textContent = "Nhập địa chỉ, bản đồ sẽ tự đến khu vực đó. Bấm lên bản đồ để ghim đúng nơi nhận hàng.";
      } else {
        const place = L.latLng(point).wrap();
        if (marker) marker.setLatLng(place);
        else {
          marker = L.marker(place, { icon, draggable:true, title:"Nơi nhận hàng", alt:"Nơi nhận hàng" }).addTo(map);
          marker.on("dragend", () => choose(marker.getLatLng()));
        }
        lat.value = place.lat.toFixed(6);
        lng.value = place.lng.toFixed(6);
        status.textContent = `Đã ghim: ${lat.value}, ${lng.value}. Kéo ghim hoặc bấm chỗ khác để sửa.`;
        if (zoom) map.setView(place, zoom);
      }
      clear.disabled = !point;
    }

    // Choosing a place by hand stops a search that is still running
    const choose = (point, zoom) => { latest += 1; clearTimeout(timer); running = null; searched = address.value.trim(); byHand = Boolean(point); setPin(point, zoom); };
    map.on("click", event => choose(event.latlng));
    clear.onclick = () => choose(null);

    let latest = 0, timer = 0, searched = "", running = null;
    // A pin found for the previous address must not be saved with the new one
    const dropFoundPin = () => { if (!byHand) setPin(null); };
    function follow() {
      clearTimeout(timer);
      const query = address.value.trim();
      if (query === searched) return;
      searched = query;
      const turn = latest += 1;
      if (query.length < 6) { running = null; dropFoundPin(); return; }
      const search = running = find(query, turn).finally(() => { if (running === search) running = null; });
    }
    async function find(query, turn) {
      status.textContent = "Đang tìm khu vực…";
      try {
        for (const [index, step] of searchSteps(query).entries()) {
          // OpenStreetMap allows one search per second
          if (index) await pause(1100);
          if (turn !== latest) return;
          const url = new URL("https://nominatim.openstreetmap.org/search");
          url.search = new URLSearchParams({ q:step.query, format:"jsonv2", limit:1, countrycodes:"vn", "accept-language":"vi" });
          const response = await fetch(url, { referrerPolicy:"origin" });
          if (!response.ok) throw new Error();
          const [found] = await response.json();
          if (turn !== latest) return;
          if (found) return show(found, step.exact);
        }
        dropFoundPin();
        status.textContent = "Chưa tìm thấy khu vực này. Bạn có thể tự bấm lên bản đồ.";
      } catch {
        if (turn !== latest) return;
        searched = "";
        dropFoundPin();
        status.textContent = "Chưa tìm được lúc này. Bạn có thể tự bấm lên bản đồ.";
      }
    }
    // A pin placed by the customer stays when the new address is close to it
    function keepPin(point, metres) {
      if (!marker || !byHand || marker.getLatLng().distanceTo(point) > metres) return false;
      setPin(marker.getLatLng(), 16);
      return true;
    }
    // Rank 26 and up is a street or a building; anything lower is only an area
    function show(found, exact) {
      const point = L.latLng(Number(found.lat), Number(found.lon)), [south, north, west, east] = found.boundingbox.map(Number);
      if (exact && found.place_rank >= 26) {
        if (keepPin(point, 2000)) return;
        byHand = false;
        setPin(point, 16);
        status.textContent = "Ghim này mới gần đúng. Hãy kéo ghim đến đúng nơi nhận hàng.";
        return;
      }
      const area = L.latLngBounds([south, west], [north, east]);
      if (keepPin(area.getCenter(), Math.max(10000, area.getCenter().distanceTo(area.getNorthEast())))) return;
      setPin(null);
      map.fitBounds(area, { maxZoom:15 });
      status.textContent = "Đã đến khu vực này. Bấm lên bản đồ để ghim đúng nơi nhận hàng.";
    }
    // Saving waits here, so the coordinates belong to the address being saved
    async function settle() {
      follow();
      const search = running;
      if (!search) return;
      await Promise.race([search, pause(8000)]);
      if (running !== search) return;
      latest += 1;
      running = null;
      searched = "";
      dropFoundPin();
      status.textContent = "Chưa tìm được lúc này. Bạn có thể tự bấm lên bản đồ.";
    }
    address.addEventListener("input", () => { latest += 1; if (running) { running = null; searched = ""; } clearTimeout(timer); timer = setTimeout(follow, 1500); });
    address.addEventListener("change", follow);
    // An empty address, or one filled in here before, gets the name of the place found
    let filled = "";
    async function describe(place, turn, accuracy) {
      const error = accuracy >= 1000 ? `${(accuracy / 1000).toFixed(1)} km` : `${Math.max(1, Math.round(accuracy))} m`;
      const pinned = `Đã ghim vị trí của bạn, sai số khoảng ${error}. Hãy kéo ghim nếu chưa đúng.`;
      status.textContent = pinned;
      if (address.value.trim() && address.value !== filled) return;
      try {
        const url = new URL("https://nominatim.openstreetmap.org/reverse");
        url.search = new URLSearchParams({ lat:place.latitude, lon:place.longitude, format:"jsonv2", zoom:18, "accept-language":"vi" });
        const response = await fetch(url, { referrerPolicy:"origin" });
        const found = response.ok ? await response.json() : {};
        if (turn !== latest || !found.display_name) return;
        const skip = [found.address?.postcode, found.address?.country];
        filled = address.value = found.display_name.split(", ").filter(part => !skip.includes(part)).join(", ");
        searched = filled.trim();
        status.textContent = `${pinned} Nhớ thêm số nhà vào địa chỉ.`;
      } catch {}
    }
    function findMe() {
      if (!window.isSecureContext) { moveToHttps(form); return; }
      const turn = latest += 1;
      clearTimeout(timer);
      running = null;
      searched = address.value.trim();
      locate.disabled = true;
      status.textContent = "Đang lấy vị trí…";
      navigator.geolocation.getCurrentPosition(({ coords }) => {
        locate.disabled = false;
        // Typing or pinning meanwhile wins
        if (turn !== latest) return;
        choose([coords.latitude, coords.longitude], 17);
        const search = running = describe(coords, latest, coords.accuracy).finally(() => { if (running === search) running = null; });
      }, error => {
        locate.disabled = false;
        if (turn !== latest) return;
        status.textContent = error.code === 1
          ? "Bạn đang chặn quyền vị trí. Hãy cho phép trong cài đặt trình duyệt, hoặc tự bấm lên bản đồ."
          : "Không lấy được vị trí. Hãy bật định vị trên máy, hoặc tự bấm lên bản đồ.";
      }, { enableHighAccuracy:true, timeout:15000 });
    }
    locate.onclick = findMe;

    if (draft) for (const name of DRAFT) if (form.elements[name] && draft[name]) form.elements[name].value = draft[name];
    map.setView(VIETNAM, 5);
    if (lat.value && lng.value) {
      searched = address.value.trim();
      byHand = true;
      setPin([Number(lat.value), Number(lng.value)], 16);
    } else { setPin(null); if (!draft) follow(); }
    if (draft) { draft = null; findMe(); }
    return { async coordinates() { await settle(); return { address:address.value, lat:lat.value, lng:lng.value }; } };
  }
  return { attach };
})();
