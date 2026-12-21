// Delivery pin on an address form: fills the hidden lat/lng fields from an OpenStreetMap map.
// The map follows the typed address, looked up with OpenStreetMap's Nominatim service.
window.SHOP_MAP = (() => {
  "use strict";
  const { el } = window.SHOP;
  const VIETNAM = [16.2, 106.8];
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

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
    const locate = el("button", "btn btn-outline-dark btn-sm rounded-pill", "Vị trí hiện tại");
    const clear = el("button", "btn btn-outline-dark btn-sm rounded-pill", "Xoá ghim");
    const status = el("p", "small mt-2 mb-0");
    for (const button of [locate, clear]) button.type = "button";
    status.setAttribute("role", "status");
    canvas.setAttribute("aria-label", "Bản đồ chọn vị trí giao hàng");
    // Browsers share the position only over HTTPS
    if (window.isSecureContext && navigator.geolocation) tools.append(locate, clear); else tools.append(clear);
    box.replaceChildren(tools, canvas, status);

    const map = L.map(canvas, { scrollWheelZoom:false });
    // The pages hide their address from other sites; OpenStreetMap needs at least the site name
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom:19, referrerPolicy:"origin", attribution:'&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
    }).addTo(map);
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
    locate.onclick = () => {
      status.textContent = "Đang lấy vị trí…";
      navigator.geolocation.getCurrentPosition(
        ({ coords }) => choose([coords.latitude, coords.longitude], 17),
        () => { status.textContent = "Không lấy được vị trí. Bạn có thể tự bấm lên bản đồ."; }, { enableHighAccuracy:true, timeout:15000 });
    };

    map.setView(VIETNAM, 5);
    if (lat.value && lng.value) {
      searched = address.value.trim();
      byHand = true;
      setPin([Number(lat.value), Number(lng.value)], 16);
    } else { setPin(null); follow(); }
    return { async coordinates() { await settle(); return { lat:lat.value, lng:lng.value }; } };
  }
  return { attach };
})();
