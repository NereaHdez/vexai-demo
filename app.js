/* VExAI static demo: OpenSeadragon viewer + pre-computed LOCUS maps. No server, no uploads. */
(function () {
  "use strict";

  const GROUP = { PB: "BT", UDH: "BT", FEA: "AT", ADH: "AT", DCIS: "MT", IC: "MT" };
  const GNAME = { BT: "Benign", AT: "Atypical", MT: "Malignant" };
  const GSUB = { BT: "PB · UDH", AT: "FEA · ADH", MT: "DCIS · IC" };
  const LNAME = { PB: "Pathological benign", UDH: "Usual ductal hyperplasia", FEA: "Flat epithelial atypia",
                  ADH: "Atypical ductal hyperplasia", DCIS: "Ductal carcinoma in situ", IC: "Invasive carcinoma" };
  const COLOR = { gate: "#6a3d9a", BT: "#2a78d6", AT: "#e07b00", MT: "#d03b3b",
                  PB: "#2a78d6", UDH: "#6aa8ee", FEA: "#eda100", ADH: "#e07b00", DCIS: "#d03b3b", IC: "#8b0000", N: "#777" };
  const LAYERS = [
    { key: "none", label: "No map" },
    { key: "gate", label: "Lesion gate" },
    { key: "BT", label: "Benign" },
    { key: "AT", label: "Atypical" },
    { key: "MT", label: "Malignant" },
  ];
  const STORE = "vexai_demo_blind_v1";
  // Notes on the two error cases (pathologists' review, November 2026)
  const NOTES = {
    BRACS_1897: "<b>Error.</b> Ductal carcinoma in situ called <b>atypical</b>. Telling atypical ductal hyperplasia from low-grade DCIS depends largely on the <i>extent</i> of the lesion (in BRACS, the 2&nbsp;mm rule), which a model that scores tiles of about 113&nbsp;µm does not measure.",
    BRACS_1842: "<b>Error.</b> Pathological benign called <b>atypical</b>. On review, the pathologists confirmed that the slide is benign: the region an earlier version of the model flagged as atypical was a columnar change with elongated nuclei but no atypia, which mimics flat epithelial atypia. This slide has no annotated regions.",
  };

  let slides = [], cur = null, mode = "explore";
  let layer = "none", autoLayer = true, opacity = 0.4, showRois = true, selTile = -1, mapItem = null;
  let answers = JSON.parse(localStorage.getItem(STORE) || "{}");

  OpenSeadragon.setImageFormatsSupported({ webp: true });
  const viewer = OpenSeadragon({
    id: "viewer", prefixUrl: "", showNavigationControl: false, showNavigator: true, navigatorPosition: "TOP_RIGHT",
    navigatorSizeRatio: 0.16, maxZoomPixelRatio: 3, visibilityRatio: 0.6, animationTime: 0.6,
    gestureSettingsMouse: { clickToZoom: false },
  });
  const canvas = document.getElementById("overlay");
  const ctx = canvas.getContext("2d");

  // ------------------------------------------------------------------ data
  fetch("data/slides.json").then(r => r.json()).then(d => {
    slides = d;
    const want = decodeURIComponent((location.hash || "").slice(1));
    renderList();
    select(slides.find(s => s.id === want) || slides[0]);
  });
  window.addEventListener("hashchange", () => {
    const s = slides.find(x => x.id === decodeURIComponent(location.hash.slice(1)));
    if (s && s !== cur && mode !== "blind") select(s);
  });

  // ------------------------------------------------------------------ tabs
  document.querySelectorAll(".tab").forEach(b => b.addEventListener("click", () => setMode(b.dataset.mode)));
  function setMode(m) {
    mode = m;
    document.querySelectorAll(".tab").forEach(b => b.classList.toggle("active", b.dataset.mode === m));
    document.getElementById("about").classList.toggle("hidden", m !== "about");
    document.getElementById("workspace").classList.toggle("hidden", m === "about");
    if (m === "about") return;
    if (m === "blind") { const first = list().find(x => !revealed(x)); if (first && first !== cur) { renderList(); select(first); return; } }
    if (m === "blind" && cur && !revealed(cur)) { setLayer("none"); selTile = -1; viewer.viewport.goHome(); }
    renderList(); renderPanel(); redraw();
  }
  // blind mode: fixed order that does not follow the lesion types
  const BLIND_ORDER = ["BRACS_1602", "BRACS_1842", "BRACS_1619", "BRACS_1955", "BRACS_301", "BRACS_1897", "BRACS_1906", "BRACS_1228"];
  const list = () => mode === "blind" ? BLIND_ORDER.map(id => slides.find(s => s.id === id)).filter(Boolean) : slides;
  const caseNo = s => list().indexOf(s) + 1;
  const revealed = s => mode !== "blind" || (answers[s.id] && answers[s.id].revealed);

  // ------------------------------------------------------------------ slide list
  function renderList() {
    const el = document.getElementById("slideList");
    el.innerHTML = "";
    list().forEach((s, i) => {
      const b = document.createElement("button");
      b.className = "scard" + (cur && cur.id === s.id ? " active" : "");
      let right;
      if (mode === "blind") {
        const a = answers[s.id];
        right = a && a.revealed ? `<span class="pill done">reviewed</span>` : `<span class="muted">to review</span>`;
      } else {
        const ok = s.pred === GROUP[s.label];
        right = `<span class="mark ${ok ? "ok" : "bad"}">${ok ? "✓" : "✗"}</span> <span class="pill ${GROUP[s.label]}">${s.label}</span>`;
      }
      b.innerHTML = `<img src="data/${s.id}/thumb.webp" alt="thumbnail of ${s.id}" loading="lazy">
        <div class="row"><span class="id">${mode === "blind" ? "Case " + (i + 1) : s.id}</span><span>${right}</span></div>`;
      b.addEventListener("click", () => select(s));
      el.appendChild(b);
    });
  }

  // ------------------------------------------------------------------ select slide
  function select(s) {
    cur = s; selTile = -1; mapItem = null;
    if (mode !== "blind") history.replaceState(null, "", "#" + s.id);
    viewer.open({ tileSource: `data/${s.id}/slide.dzi` });
    viewer.addOnceHandler("open", () => { if (layer !== "none" && revealed(s)) addMap(); redraw(); });
    if (mode === "blind" && !revealed(s)) layer = "none";
    else if (mode !== "blind" && autoLayer) layer = s.pred;
    renderList(); renderPanel();
  }

  // ------------------------------------------------------------------ maps
  function addMap() {
    if (mapItem) { viewer.world.removeItem(mapItem); mapItem = null; }
    if (layer === "none" || !cur) return;
    const s = cur;
    viewer.addSimpleImage({
      url: `data/${s.id}/map_${layer}.png`, x: 0, y: 0, width: s.map_width, opacity: opacity,
      success: e => { if (cur === s) mapItem = e.item; else viewer.world.removeItem(e.item); },
    });
  }
  function setLayer(k) { layer = k; addMap(); renderPanel(); renderLegend(); }

  function renderLegend() {
    const el = document.getElementById("legend");
    if (layer === "none" || !cur || !revealed(cur)) { el.classList.add("hidden"); return; }
    el.classList.remove("hidden");
    const c = COLOR[layer];
    const what = layer === "gate" ? "P(tile is lesion)" : `${GNAME[layer]} evidence: gate × P(${layer})`;
    const sc = "transparent below 0.1, full from 0.6";
    el.innerHTML = `<div>${what}</div><div class="ramp" style="background:linear-gradient(90deg, ${c}00, ${c})"></div>
      <div class="ends"><span>0.1</span><span>0.6</span></div><div class="muted" style="font-size:11px">${sc}</div>`;
  }

  // ------------------------------------------------------------------ right panel
  function probBars(s) {
    return ["BT", "AT", "MT"].map(k => `<div class="prob"><span>${GNAME[k]}</span>
      <div class="track"><div class="fill" style="width:${(100 * s.probs[k]).toFixed(1)}%;background:${COLOR[k]}"></div></div>
      <span>${s.probs[k].toFixed(2)}</span></div>`).join("");
  }

  function layerButtons(locked) {
    return `<div class="layers">${LAYERS.map(l => `<button class="layer ${layer === l.key ? "active" : ""}" data-l="${l.key}" ${locked ? "disabled" : ""}>
      <span class="sw" style="background:${l.key === "none" ? "#fff;border:1px solid #ccc" : COLOR[l.key]}"></span>${l.label}</button>`).join("")}</div>
      <div class="ctl"><span>Opacity</span><input type="range" id="op" min="0.1" max="1" step="0.05" value="${opacity}" ${locked ? "disabled" : ""}></div>
      <div class="ctl"><label><input type="checkbox" id="roi" ${showRois ? "checked" : ""} ${locked ? "disabled" : ""}> Pathologists' annotated regions</label></div>`;
  }

  function tilesBlock(s) {
    return `<h3>Strongest ${GNAME[s.pred].toLowerCase()} tiles</h3>
      <div class="tiles">${s.top.map((t, i) => `<button data-t="${i}" class="${selTile === i ? "sel" : ""}" title="evidence ${t.v}">
      <img src="data/${s.id}/top_${i}.webp" alt="tile ${i + 1}" loading="lazy"></button>`).join("")}</div>
      <p class="muted">The 8 tiles with the highest evidence for the predicted class. Click one to go there.</p>`;
  }

  function noteFor(s) {
    if (NOTES[s.id]) return `<div class="note err">${NOTES[s.id]}</div>`;
    const g = GROUP[s.label];
    if (s.pred === g) {
      return `<div class="note">Correct: ${LNAME[s.label].toLowerCase()} (${s.label}) called <b>${GNAME[s.pred].toLowerCase()}</b> with probability ${s.probs[s.pred].toFixed(2)}. Compare where the map lights up with the annotated regions.</div>`;
    }
    const sorted = ["BT", "AT", "MT"].sort((a, b) => s.probs[b] - s.probs[a]);
    return `<div class="note err"><b>Error.</b> ${LNAME[s.label]} (${s.label}, ${GNAME[g].toLowerCase()} group) called <b>${GNAME[s.pred].toLowerCase()}</b>. The evidence was split: ${GNAME[sorted[0]].toLowerCase()} ${s.probs[sorted[0]].toFixed(2)}, ${GNAME[sorted[1]].toLowerCase()} ${s.probs[sorted[1]].toFixed(2)}, ${GNAME[g].toLowerCase()} ${s.probs[g].toFixed(2)}. Look at the malignant map inside the annotated regions.</div>`;
  }

  function renderPanel() {
    const el = document.getElementById("panel"), s = cur;
    if (!s) return;
    let html = "";
    if (mode === "blind" && !revealed(s)) {
      const a = answers[s.id] || {};
      html += `<h2>Case ${caseNo(s)} of ${slides.length}</h2>
        <p class="muted">Look at the slide first. Label, prediction and maps stay hidden until you answer.</p>
        <h3>Your call</h3>
        <div class="calls">${["BT", "AT", "MT"].map(k => `<button class="call ${k} ${a.call === k ? "sel" : ""}" data-c="${k}">${GNAME[k]}<small>${GSUB[k]}</small></button>`).join("")}</div>
        <button class="primary" id="reveal" ${a.call ? "" : "disabled"}>Reveal label, prediction and maps</button>
        <h3>Maps</h3>${layerButtons(true)}`;
    } else {
      const g = GROUP[s.label], ok = s.pred === g;
      html += `<h2>${s.id}</h2><div class="muted">BRACS test set · ${s.n_tiles.toLocaleString("en")} tiles · ${s.um_per_px} µm/px here</div>
        <h3>Reference (BRACS)</h3>
        <div class="kv"><span>${LNAME[s.label]}</span><span class="pill ${g}">${s.label}</span></div>
        <h3>LOCUS prediction</h3>${probBars(s)}
        <div class="kv"><span>Predicted</span><b class="${ok ? "ok" : "bad"}">${GNAME[s.pred]} ${ok ? "✓" : "✗"}</b></div>`;
      if (mode === "blind") {
        const a = answers[s.id];
        html += `<div class="kv"><span>Your call</span><b class="${a.call === g ? "ok" : "bad"}">${GNAME[a.call]} ${a.call === g ? "✓" : "✗"}</b></div>`;
      }
      html += `<h3>Maps</h3>${layerButtons(false)}${noteFor(s) ? "<h3>Case note</h3>" + noteFor(s) : ""}${tilesBlock(s)}`;
      if (mode === "blind") html += summary();
    }
    el.innerHTML = html;
    el.querySelectorAll("[data-l]").forEach(b => b.addEventListener("click", () => { autoLayer = false; setLayer(b.dataset.l); }));
    const op = el.querySelector("#op");
    if (op) op.addEventListener("input", e => { opacity = +e.target.value; if (mapItem) mapItem.setOpacity(opacity); });
    const roi = el.querySelector("#roi");
    if (roi) roi.addEventListener("change", e => { showRois = e.target.checked; redraw(); });
    el.querySelectorAll("[data-c]").forEach(b => b.addEventListener("click", () => {
      answers[s.id] = { call: b.dataset.c }; save(); renderPanel();
    }));
    const rv = el.querySelector("#reveal");
    if (rv) rv.addEventListener("click", () => {
      answers[s.id].revealed = true; save(); setLayer(s.pred); renderList(); renderPanel(); redraw();
    });
    el.querySelectorAll("[data-t]").forEach(b => b.addEventListener("click", () => goTile(+b.dataset.t)));
    const rs = el.querySelector("#reset");
    if (rs) rs.addEventListener("click", () => { answers = {}; save(); setLayer("none"); renderList(); renderPanel(); redraw(); });
    renderLegend();
  }

  function summary() {
    const done = slides.filter(s => answers[s.id] && answers[s.id].revealed);
    const you = done.filter(s => answers[s.id].call === GROUP[s.label]).length;
    const model = done.filter(s => s.pred === GROUP[s.label]).length;
    const agree = done.filter(s => answers[s.id].call === s.pred).length;
    return `<h3>Your review so far</h3>
      <div class="kv"><span>Cases reviewed</span><b>${done.length} / ${slides.length}</b></div>
      <div class="kv"><span>You vs reference</span><b>${you} / ${done.length}</b></div>
      <div class="kv"><span>LOCUS vs reference</span><b>${model} / ${done.length}</b></div>
      <div class="kv"><span>You and LOCUS agree</span><b>${agree} / ${done.length}</b></div>
      <button class="ghost" id="reset" style="margin-top:8px">Start again</button>`;
  }
  const save = () => localStorage.setItem(STORE, JSON.stringify(answers));

  function goTile(i) {
    const t = cur.top[i], item = viewer.world.getItemAt(0);
    if (!item) return;
    selTile = i;
    const pad = t.s * 4;
    viewer.viewport.fitBounds(item.imageToViewportRectangle(t.x - pad, t.y - pad, t.s + 2 * pad, t.s + 2 * pad));
    renderPanel(); redraw();
  }

  // ------------------------------------------------------------------ overlay: ROIs, selected tile, scale bar
  function redraw() {
    const r = canvas.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(r.width * dpr) || canvas.height !== Math.round(r.height * dpr)) {
      canvas.width = Math.round(r.width * dpr); canvas.height = Math.round(r.height * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, r.width, r.height);
    const item = viewer.world.getItemAt(0);
    if (!item || !cur) return;
    scaleBar(item);
    if (!revealed(cur)) return;
    const P = (x, y) => item.imageToViewerElementCoordinates(new OpenSeadragon.Point(x, y));
    if (showRois) {
      cur.rois.forEach(roi => {
        ctx.beginPath();
        roi.pts.forEach(([x, y], j) => { const p = P(x, y); j ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y); });
        ctx.closePath();
        ctx.lineWidth = 3.2; ctx.strokeStyle = "rgba(0,0,0,.75)"; ctx.stroke();
        ctx.lineWidth = 1.8; ctx.strokeStyle = COLOR[roi.cls] || "#333"; ctx.stroke();
      });
    }
    if (selTile >= 0) {
      const t = cur.top[selTile], a = P(t.x, t.y), b = P(t.x + t.s, t.y + t.s);
      ctx.lineWidth = 2.5; ctx.strokeStyle = "#3547a1"; ctx.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y);
    }
  }
  function scaleBar(item) {
    const el = document.getElementById("scalebar");
    const zoom = item.viewportToImageZoom(viewer.viewport.getZoom(true));   // screen px per image px
    const umPerScreenPx = cur.um_per_px / zoom;
    const nice = [5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000];
    let um = nice.find(n => n / umPerScreenPx >= 70) || nice[nice.length - 1];
    el.querySelector(".bar").style.width = (um / umPerScreenPx).toFixed(0) + "px";
    el.querySelector("span").textContent = um >= 1000 ? um / 1000 + " mm" : um + " µm";
  }
  viewer.addHandler("update-viewport", redraw);
  window.addEventListener("resize", redraw);

  document.getElementById("zin").onclick = () => viewer.viewport.zoomBy(1.6);
  document.getElementById("zout").onclick = () => viewer.viewport.zoomBy(1 / 1.6);
  document.getElementById("zhome").onclick = () => viewer.viewport.goHome();
})();
