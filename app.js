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
  // validation mode (the VExAI questionnaire): session, answers and drawn regions, kept in this browser
  const VSTORE = "vexai_demo_validation_v2";
  let V = JSON.parse(localStorage.getItem(VSTORE) || "null") || { types: null, order: [], ans: {}, finished: false };
  let vView = "overlay", vOp = 0.5, drawing = false, stroke = null, selReg = -1, heatItem = null, heatItem2 = null, viewer2 = null;
  const heatCache = {};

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
    if (!want) setMode("validate");   // the demo opens on the validation questionnaire
  });
  window.addEventListener("hashchange", () => {
    const s = slides.find(x => x.id === decodeURIComponent(location.hash.slice(1)));
    if (s && s !== cur && mode !== "blind" && mode !== "validate") select(s);
  });

  // ------------------------------------------------------------------ tabs
  document.querySelectorAll(".tab").forEach(b => b.addEventListener("click", () => setMode(b.dataset.mode)));
  function setMode(m) {
    if (mode === "validate" && m !== "validate") leaveValidate();
    mode = m;
    document.querySelectorAll(".tab").forEach(b => b.classList.toggle("active", b.dataset.mode === m));
    document.getElementById("about").classList.toggle("hidden", m !== "about");
    document.getElementById("workspace").classList.toggle("hidden", m === "about");
    if (m === "about") return;
    if (m === "validate") { enterValidate(); return; }
    if (m === "blind") { const first = list().find(x => !revealed(x)); if (first && first !== cur) { renderList(); select(first); return; } }
    if (m === "blind" && cur && !revealed(cur)) { setLayer("none"); selTile = -1; viewer.viewport.goHome(); }
    renderList(); renderPanel(); redraw();
  }
  // blind mode: fixed order that does not follow the lesion types
  const BLIND_ORDER = ["BRACS_1602", "BRACS_1842", "BRACS_1619", "BRACS_1955", "BRACS_301", "BRACS_1897", "BRACS_1906", "BRACS_1228"];
  const list = () => mode === "blind" ? BLIND_ORDER.map(id => slides.find(s => s.id === id)).filter(Boolean)
    : mode === "validate" ? V.order.map(id => slides.find(s => s.id === id)).filter(Boolean) : slides;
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
      if (mode === "validate") {
        const a = V.ans[s.id], st = cur && cur.id === s.id ? "cur" : a && a.done ? "done" : "todo";
        right = `<span class="vdot ${st}"></span><span class="muted">${st === "done" ? "validated" : st === "cur" ? "current" : "pending"}</span>`;
      } else if (mode === "blind") {
        const a = answers[s.id];
        right = a && a.revealed ? `<span class="pill done">reviewed</span>` : `<span class="muted">to review</span>`;
      } else {
        const ok = s.pred === GROUP[s.label];
        right = `<span class="mark ${ok ? "ok" : "bad"}">${ok ? "✓" : "✗"}</span> <span class="pill ${GROUP[s.label]}">${s.label}</span>`;
      }
      b.innerHTML = `<img src="data/${s.id}/thumb.webp" alt="thumbnail of ${s.id}" loading="lazy">
        <div class="row"><span class="id">${mode === "blind" || mode === "validate" ? "Case " + (i + 1) : s.id}</span><span>${right}</span></div>`;
      b.addEventListener("click", () => select(s));
      el.appendChild(b);
    });
  }

  // ------------------------------------------------------------------ select slide
  function select(s) {
    cur = s; selTile = -1; mapItem = null; heatItem = null; selReg = -1; drawing = false; stroke = null;
    canvas.style.pointerEvents = "none"; canvas.style.cursor = "";
    if (mode !== "blind" && mode !== "validate") history.replaceState(null, "", "#" + s.id);
    viewer.open({ tileSource: `data/${s.id}/slide.dzi` });
    viewer.addOnceHandler("open", () => { if (mode === "validate") addHeat(); else if (layer !== "none" && revealed(s)) addMap(); redraw(); });
    if (mode === "validate") openSecond();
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
    if (mode === "validate") return renderValidate();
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
    if (mode === "validate") return drawRegions(item);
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

  // ================================================================== VALIDATION MODE
  // The VExAI questionnaire: a pathologist judges the heatmap of each case (three questions),
  // can outline the regions of interest the map missed, and leaves comments. Everything is kept
  // in this browser and can be exported as CSV (answers) and GeoJSON (regions, QuPath format).
  const VLABELS = [
    { key: "high", name: "High attention", color: "#d62828" },
    { key: "medium", name: "Medium attention", color: "#e9b000" },
    { key: "low", name: "Low attention", color: "#2a9d55" },
  ];
  const VORDER = ["BRACS_1602", "BRACS_1842", "BRACS_1619", "BRACS_1955", "BRACS_301", "BRACS_1897", "BRACS_1906", "BRACS_1228"];
  const vsave = () => localStorage.setItem(VSTORE, JSON.stringify(V));
  const vans = s => (V.ans[s.id] = V.ans[s.id] || { q1: null, q2: null, q3: null, q4: null, comments: "", regions: [], done: false });
  const wrap = document.querySelector(".viewer-wrap");

  // heatmap: the LOCUS evidence map of the predicted class, recoloured blue → red
  function jet(t) {
    const stops = [[0, [49, 54, 149]], [0.25, [69, 117, 180]], [0.45, [116, 196, 118]], [0.65, [254, 224, 61]], [0.82, [244, 109, 67]], [1, [190, 20, 38]]];
    for (let i = 1; i < stops.length; i++) {
      if (t <= stops[i][0]) {
        const [a, ca] = stops[i - 1], [b, cb] = stops[i], f = (t - a) / (b - a);
        return ca.map((c, k) => Math.round(c + f * (cb[k] - c)));
      }
    }
    return stops[stops.length - 1][1];
  }
  function heatURL(s) {
    if (heatCache[s.id]) return Promise.resolve(heatCache[s.id]);
    return new Promise(ok => {
      const img = new Image();
      img.onload = () => {
        // upsample x3 with smoothing so the 4-px tile grid reads as a field, then colour blue → red
        const S = 3, c = document.createElement("canvas"); c.width = img.width * S; c.height = img.height * S;
        const g = c.getContext("2d"); g.imageSmoothingEnabled = true; g.imageSmoothingQuality = "high";
        g.drawImage(img, 0, 0, c.width, c.height);
        const d = g.getImageData(0, 0, c.width, c.height), p = d.data;
        for (let i = 0; i < p.length; i += 4) {
          const a = p[i + 3];
          if (a < 26) { p[i + 3] = 0; continue; }            // below ~0.15: transparent, so the tissue stays visible
          const [r, gg, b] = jet(a / 255);
          p[i] = r; p[i + 1] = gg; p[i + 2] = b; p[i + 3] = Math.min(255, 90 + a);
        }
        g.putImageData(d, 0, 0);
        ok(heatCache[s.id] = c.toDataURL());
      };
      img.src = `data/${s.id}/map_${s.pred}.png`;
    });
  }
  function addHeat() {
    const s = cur;
    if (heatItem) { viewer.world.removeItem(heatItem); heatItem = null; }
    if (!V.types || V.finished) return;                     // no map on the start and summary screens
    heatURL(s).then(url => {
      if (cur !== s || mode !== "validate") return;
      viewer.addSimpleImage({ url, x: 0, y: 0, width: s.map_width, opacity: vView === "overlay" ? vOp : 0,
        success: e => { if (cur === s && mode === "validate") heatItem = e.item; else viewer.world.removeItem(e.item); } });
    });
  }

  // side-by-side view: a second viewer, locked to the first one
  let syncing = false;
  function ensureSecond() {
    if (viewer2) return;
    viewer2 = OpenSeadragon({ id: "viewer2", prefixUrl: "", showNavigationControl: false, maxZoomPixelRatio: 3,
      visibilityRatio: 0.6, animationTime: 0.6, gestureSettingsMouse: { clickToZoom: false } });
    const link = (a, b) => a.addHandler("viewport-change", () => {
      if (syncing || !b.world.getItemCount()) return;
      syncing = true;
      b.viewport.zoomTo(a.viewport.getZoom(), null, true);
      b.viewport.panTo(a.viewport.getCenter(), true);
      syncing = false;
    });
    link(viewer, viewer2); link(viewer2, viewer);
  }
  function openSecond() {
    if (vView !== "split" || !cur) return;
    ensureSecond();
    const s = cur;
    heatItem2 = null;
    viewer2.open({ tileSource: `data/${s.id}/slide.dzi` });
    viewer2.addOnceHandler("open", () => {
      heatURL(s).then(url => viewer2.addSimpleImage({ url, x: 0, y: 0, width: s.map_width, opacity: Math.max(vOp, 0.75),
        success: e => { heatItem2 = e.item; syncing = true; viewer2.viewport.zoomTo(viewer.viewport.getZoom(), null, true); viewer2.viewport.panTo(viewer.viewport.getCenter(), true); syncing = false; } }));
    });
  }
  function setView(v) {
    vView = v;
    wrap.classList.toggle("split", v === "split");
    if (viewer.navigator) viewer.navigator.element.style.display = v === "split" ? "none" : "";
    if (heatItem) heatItem.setOpacity(v === "overlay" ? vOp : 0);
    if (v === "split") openSecond();
    setTimeout(() => { viewer.forceResize && viewer.forceResize(); viewer2 && viewer2.forceResize && viewer2.forceResize(); redraw(); }, 30);
    renderValidate();
  }

  function enterValidate() {
    wrap.classList.add("validating"); document.body.classList.add("validating");
    if (mapItem) { viewer.world.removeItem(mapItem); mapItem = null; }
    if (V.types && !V.finished) {
      const next = list().find(s => !vans(s).done) || list()[0];
      renderList();
      if (next) { select(next); return; }
    }
    renderList(); renderValidate(); redraw();
  }
  function leaveValidate() {
    wrap.classList.remove("validating", "split"); document.body.classList.remove("validating", "vsetup");
    if (viewer.navigator) viewer.navigator.element.style.display = "";
    if (heatItem) { viewer.world.removeItem(heatItem); heatItem = null; }
    stopDrawing();
    selReg = -1;
    if (cur) setTimeout(() => select(cur), 0);
  }

  // ---------------------------------------------------------------- drawing regions
  function startDrawing() {
    drawing = true; stroke = null; selReg = -1;
    canvas.style.pointerEvents = "auto"; canvas.style.cursor = "crosshair";
    renderValidate(); redraw();
  }
  function stopDrawing() {
    drawing = false; stroke = null;
    canvas.style.pointerEvents = "none"; canvas.style.cursor = "";
  }
  const toImage = (ev) => {
    const item = viewer.world.getItemAt(0), r = canvas.getBoundingClientRect();
    const p = item.viewerElementToImageCoordinates(new OpenSeadragon.Point(ev.clientX - r.left, ev.clientY - r.top));
    return [Math.round(p.x), Math.round(p.y)];
  };
  canvas.addEventListener("pointerdown", ev => {
    if (!drawing || mode !== "validate") return;
    ev.preventDefault(); canvas.setPointerCapture(ev.pointerId);
    stroke = [toImage(ev)]; redraw();
  });
  canvas.addEventListener("pointermove", ev => {
    if (!drawing || !stroke) return;
    const p = toImage(ev), q = stroke[stroke.length - 1];
    const item = viewer.world.getItemAt(0), zoom = item.viewportToImageZoom(viewer.viewport.getZoom(true));
    if (Math.hypot(p[0] - q[0], p[1] - q[1]) * zoom >= 3) { stroke.push(p); redraw(); }
  });
  canvas.addEventListener("pointerup", () => {
    if (!drawing || !stroke) return;
    const a = vans(cur);
    if (stroke.length >= 3) { a.regions.push({ pts: stroke, label: "high", comment: "" }); selReg = a.regions.length - 1; vsave(); }
    stopDrawing(); renderValidate(); redraw();
  });
  canvas.addEventListener("wheel", ev => { if (drawing) { ev.preventDefault(); viewer.viewport.zoomBy(ev.deltaY < 0 ? 1.2 : 1 / 1.2); } }, { passive: false });
  function inside(pt, poly) {
    let c = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i], [xj, yj] = poly[j];
      if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < (xj - xi) * (pt[1] - yi) / (yj - yi) + xi) c = !c;
    }
    return c;
  }
  viewer.addHandler("canvas-click", e => {
    if (mode !== "validate" || drawing || !e.quick || !cur) return;
    const item = viewer.world.getItemAt(0); if (!item) return;
    const p = item.viewerElementToImageCoordinates(e.position), regs = vans(cur).regions;
    const i = regs.map((r, k) => k).reverse().find(k => inside([p.x, p.y], regs[k].pts));
    selReg = i === undefined ? -1 : i;
    renderValidate(); redraw();
  });
  function drawRegions(item) {
    if (!cur) return;
    const P = (x, y) => item.imageToViewerElementCoordinates(new OpenSeadragon.Point(x, y));
    const path = pts => { ctx.beginPath(); pts.forEach(([x, y], j) => { const p = P(x, y); j ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y); }); };
    (V.ans[cur.id] ? V.ans[cur.id].regions : []).forEach((r, k) => {
      const col = (VLABELS.find(l => l.key === r.label) || VLABELS[0]).color;
      path(r.pts); ctx.closePath();
      ctx.fillStyle = col + (k === selReg ? "40" : "22"); ctx.fill();
      ctx.lineWidth = k === selReg ? 3.5 : 2.2; ctx.strokeStyle = "rgba(0,0,0,.6)"; ctx.stroke();
      ctx.lineWidth = k === selReg ? 2.2 : 1.4; ctx.strokeStyle = col; ctx.stroke();
      const c = P(r.pts[0][0], r.pts[0][1]);
      ctx.font = "bold 12px system-ui"; ctx.fillStyle = "#fff"; ctx.strokeStyle = "rgba(0,0,0,.7)"; ctx.lineWidth = 3;
      ctx.strokeText("R" + (k + 1), c.x + 4, c.y - 4); ctx.fillText("R" + (k + 1), c.x + 4, c.y - 4);
    });
    if (stroke && stroke.length > 1) {
      path(stroke); ctx.lineWidth = 2; ctx.strokeStyle = "#111"; ctx.setLineDash([6, 4]); ctx.stroke(); ctx.setLineDash([]);
    }
  }

  // ---------------------------------------------------------------- panel
  const yesNo = (name, val) => `<div class="yn">${["yes", "no"].map(v =>
    `<button class="ynb ${val === v ? "sel" : ""}" data-q="${name}" data-v="${v}">${v === "yes" ? "Yes" : "No"}</button>`).join("")}</div>`;
  // question 3 uses the four ranges of the VExAI manual
  const BANDS = [{ k: "0-30", t: "Poor" }, { k: "31-60", t: "Partial" }, { k: "61-85", t: "Good" }, { k: "86-100", t: "Excellent" }];
  const bands = val => `<div class="bands">${BANDS.map(b =>
    `<button class="bandb ${val === b.k ? "sel" : ""}" data-q="q3" data-v="${b.k}">${b.k}%<small>${b.t}</small></button>`).join("")}</div>`;
  const complete = a => a.q1 && a.q2 && a.q3 != null && (a.q1 === "yes" || a.q4);

  function renderValidate() {
    const el = document.getElementById("panel"), leg = document.getElementById("legend");
    leg.classList.add("hidden");
    document.body.classList.remove("vsetup");
    if (!V.types) return renderSetup(el);
    if (V.finished) return renderSummary(el);
    const s = cur;
    if (!s || !V.order.includes(s.id)) { const f = list()[0]; if (f) select(f); return; }
    const a = vans(s), k = list().indexOf(s) + 1, n = list().length, nDone = list().filter(x => vans(x).done).length;
    leg.classList.remove("hidden");
    leg.innerHTML = `<div>LOCUS evidence for <b>${GNAME[s.pred].toLowerCase()}</b></div>
      <div class="ramp" style="background:linear-gradient(90deg,rgb(49,54,149),rgb(69,117,180),rgb(116,196,118),rgb(254,224,61),rgb(244,109,67),rgb(190,20,38))"></div>
      <div class="ends"><span>low</span><span>high</span></div>`;
    syncChrome(k, n, nDone, a);
    let html = `<div class="vhead"><h2>Case ${k} of ${n}</h2>${a.done ? `<span class="vdone">✓ validated</span>` : ""}</div>
      <div class="vdx"><div><div class="lab">Diagnosis (BRACS)</div><div class="nm">${LNAME[s.label]}</div></div><span class="pill ${GROUP[s.label]}">${s.label}</span></div>
      <div class="vmapnote">The heatmap shows where LOCUS found evidence for <b>${GNAME[s.pred].toLowerCase()}</b>, the class it predicted.</div>
      <h3>Questions</h3>
      <div class="q"><div class="qt"><span class="qn">1</span>Does the heatmap correctly highlight the regions of interest?</div>${yesNo("q1", a.q1)}</div>
      <div class="q"><div class="qt"><span class="qn">2</span>Does the map mark irrelevant areas as regions of interest?</div>${yesNo("q2", a.q2)}</div>
      <div class="q"><div class="qt"><span class="qn">3</span>What share of the regions of interest did the model detect?</div>${bands(a.q3)}</div>`;
    if (a.q1 === "no") {
      html += `<div class="q"><div class="qt"><span class="qn">4</span>Do you want to outline the regions of interest yourself?</div>${yesNo("q4", a.q4)}</div>`;
    }
    if (a.q1 === "no" && a.q4 === "yes") {
      html += `<h3>Your regions</h3>
        <p class="muted">${drawing ? "<b>Drawing:</b> press, drag and release on the slide." : "Press <b>New region</b> (pencil, left of the slide) and draw freehand. Click a region to select it."}</p>
        <div class="regs">${a.regions.map((r, i) => `<div class="reg ${i === selReg ? "sel" : ""}" data-r="${i}">
          <div class="rh"><span class="rsw" style="background:${(VLABELS.find(l => l.key === r.label) || VLABELS[0]).color}"></span><b>R${i + 1}</b>
            <select data-rl="${i}">${VLABELS.map(l => `<option value="${l.key}" ${r.label === l.key ? "selected" : ""}>${l.name}</option>`).join("")}</select>
            <button class="x" data-rd="${i}" title="Delete region">✕</button></div>
          <input data-rc="${i}" placeholder="Comment on this region (optional)" value="${(r.comment || "").replace(/"/g, "&quot;")}">
        </div>`).join("") || `<p class="muted">No regions yet.</p>`}</div>`;
    }
    html += `<h3>Comments</h3>
      <textarea id="vcom" rows="3" placeholder="Anything else about this case: findings, artefacts, what the map misses…">${a.comments || ""}</textarea>
      ${complete(a)
        ? (list().every(x => vans(x).done)
            ? `<button class="primary" id="vfinish">Finish and see the summary</button>`
            : `<button class="primary" id="vgo">Next case →</button>`)
        : `<p class="muted">Answer questions 1 to 3${a.q1 === "no" ? " and 4" : ""} to validate this case.</p>`}
      <button class="ghost" id="vreset" style="margin-top:12px">New session</button>`;
    el.innerHTML = html;

    el.querySelectorAll("[data-q]").forEach(b => b.addEventListener("click", () => {
      a[b.dataset.q] = b.dataset.v;
      if (b.dataset.q === "q1" && b.dataset.v === "yes") a.q4 = null;
      a.done = !!complete(a);
      vsave(); renderValidate();
    }));
    el.querySelectorAll("[data-r]").forEach(d => d.addEventListener("click", ev => {
      if (ev.target.closest("select,input,button")) return;
      selReg = +d.dataset.r; renderValidate(); redraw();
    }));
    el.querySelectorAll("[data-rl]").forEach(x => x.addEventListener("change", () => { a.regions[+x.dataset.rl].label = x.value; vsave(); renderValidate(); redraw(); }));
    el.querySelectorAll("[data-rc]").forEach(x => x.addEventListener("input", () => { a.regions[+x.dataset.rc].comment = x.value; vsave(); }));
    el.querySelectorAll("[data-rd]").forEach(x => x.addEventListener("click", () => { a.regions.splice(+x.dataset.rd, 1); selReg = -1; vsave(); renderValidate(); redraw(); }));
    el.querySelector("#vcom").addEventListener("input", e => { a.comments = e.target.value; vsave(); });
    const go = el.querySelector("#vgo"); if (go) go.addEventListener("click", nextCase);
    const fin = el.querySelector("#vfinish"); if (fin) fin.addEventListener("click", finishSession);
    el.querySelector("#vreset").addEventListener("click", () => {
      if (!confirm("Start a new session? Your answers and regions in this browser will be deleted.")) return;
      V = { types: null, order: [], ans: {}, finished: false }; vsave(); stopDrawing(); renderList(); renderValidate(); redraw();
    });
  }

  // ---------------------------------------------------------------- rail and bottom bar (VExAIpath layout)
  const $ = id => document.getElementById(id);
  const ZMIN = () => viewer.viewport.getMinZoom(), ZMAX = () => viewer.viewport.getMaxZoom();
  function zoomToSlider(z) { return Math.log(z / ZMIN()) / Math.log(ZMAX() / ZMIN()); }
  function syncZoom() {
    if (mode !== "validate" || !viewer.world.getItemAt(0)) return;
    const z = viewer.viewport.getZoom(true);
    $("vb-zoom").value = zoomToSlider(z);
    $("vb-pct").textContent = Math.round(100 * viewer.world.getItemAt(0).viewportToImageZoom(z)) + "%";
  }
  viewer.addHandler("zoom", syncZoom);
  viewer.addHandler("open", syncZoom);
  function syncChrome(k, n, nDone, a) {
    const L = list();
    $("vb-cases").innerHTML = L.map((x, i) => `<button class="vb-dot ${vans(x).done ? "done" : ""} ${x === cur ? "cur" : ""}" data-i="${i}" title="Case ${i + 1}${vans(x).done ? " · validated" : ""}"></button>`).join("");
    $("vb-cases").querySelectorAll("[data-i]").forEach(b => b.addEventListener("click", () => { stopDrawing(); select(L[+b.dataset.i]); }));
    $("vb-count").textContent = `${nDone} of ${n} validated`;
    $("vr-blend").value = vOp; $("vr-blend").disabled = vView === "split";
    $("vr-split").classList.toggle("on", vView === "split");
    $("vr-orig").classList.toggle("on", vView === "overlay" && vOp === 0);
    $("vr-map").classList.toggle("on", vView === "overlay" && vOp === 1);
    const canDraw = a.q1 === "no" && a.q4 === "yes";
    $("vr-new").classList.toggle("hidden", !canDraw);
    $("vr-new").classList.toggle("on", drawing);
    $("vr-new-l").textContent = drawing ? "Drawing…" : "New region";
  }
  const setOp = v => { vOp = v; if (vView !== "overlay") return setView("overlay"); if (heatItem) heatItem.setOpacity(vOp); renderValidate(); };
  $("vr-blend").addEventListener("input", e => { vOp = +e.target.value; if (heatItem) heatItem.setOpacity(vOp); });
  $("vr-blend").addEventListener("change", () => renderValidate());
  $("vr-orig").addEventListener("click", () => setOp(0));
  $("vr-map").addEventListener("click", () => setOp(1));
  $("vr-split").addEventListener("click", () => setView(vView === "split" ? "overlay" : "split"));
  $("vr-new").addEventListener("click", () => drawing ? (stopDrawing(), renderValidate(), redraw()) : startDrawing());
  $("vb-zin").addEventListener("click", () => viewer.viewport.zoomBy(1.5));
  $("vb-zout").addEventListener("click", () => viewer.viewport.zoomBy(1 / 1.5));
  $("vb-reset").addEventListener("click", () => viewer.viewport.goHome());
  $("vb-zoom").addEventListener("input", e => viewer.viewport.zoomTo(ZMIN() * Math.pow(ZMAX() / ZMIN(), +e.target.value)));
  function nextCase() {
    const L = list(), k = L.indexOf(cur) + 1;
    stopDrawing();
    select(L.slice(k).find(x => !vans(x).done) || L.find(x => !vans(x).done) || L[k % L.length]);
  }
  function finishSession() { stopDrawing(); V.finished = true; vsave(); renderList(); renderValidate(); redraw(); }

  function renderSetup(el) {
    document.body.classList.add("vsetup");
    const n = t => VORDER.filter(id => { const s = slides.find(x => x.id === id); return s && GROUP[s.label] === t; }).length;
    el.innerHTML = `<h2>Validate the heatmaps</h2>
      <p class="muted">This is the questionnaire VExAI uses with pathologists. For each case you see the slide with the model's heatmap and answer three questions about it. If the map misses the lesion, you can outline the regions of interest yourself.</p>
      <h3>Case types</h3>
      ${["BT", "AT", "MT"].map(t => `<label class="chk"><input type="checkbox" data-t="${t}" checked>
        <span class="pill ${t}">${GNAME[t]}</span> <span class="muted">${GSUB[t]} · ${n(t)} cases</span></label>`).join("")}
      <button class="primary" id="vstart">Start validation</button>
      <p class="muted" style="margin-top:12px">Your answers stay in this browser. At the end you can download them as CSV, and your regions as GeoJSON (QuPath format).</p>`;
    el.querySelector("#vstart").addEventListener("click", () => {
      const types = [...el.querySelectorAll("[data-t]")].filter(c => c.checked).map(c => c.dataset.t);
      if (!types.length) return;
      V = { types, order: VORDER.filter(id => { const s = slides.find(x => x.id === id); return s && types.includes(GROUP[s.label]); }), ans: {}, finished: false };
      vsave(); renderList(); select(list()[0]);
    });
  }

  function renderSummary(el) {
    document.body.classList.add("vsetup");
    if (heatItem) { viewer.world.removeItem(heatItem); heatItem = null; }
    const L = list(), A = L.map(s => vans(s));
    const cnt = (q, v) => A.filter(a => a[q] === v).length;
    const nb = BANDS.map(b => A.filter(a => a.q3 === b.k).length), mx = Math.max(1, ...nb);
    const nreg = A.reduce((x, a) => x + a.regions.length, 0);
    el.innerHTML = `<h2>Session complete</h2><p class="muted">Thank you. This is what a validation session produces.</p>
      <h3>Your answers</h3>
      <div class="kv"><span>Cases validated</span><b>${A.filter(a => a.done).length} of ${L.length}</b></div>
      <div class="sq"><span class="qn">1</span>Map highlights the regions of interest<div class="yn2"><span>Yes <b>${cnt("q1", "yes")}</b></span><span>No <b>${cnt("q1", "no")}</b></span></div></div>
      <div class="sq"><span class="qn">2</span>Map marks irrelevant areas<div class="yn2"><span>Yes <b>${cnt("q2", "yes")}</b></span><span>No <b>${cnt("q2", "no")}</b></span></div></div>
      <div class="sq"><span class="qn">3</span>Share of the regions detected
        ${BANDS.map((b, i) => `<div class="sbar"><span>${b.k}%</span><i style="width:${(100 * nb[i] / mx).toFixed(0)}%"></i><b>${nb[i]}</b></div>`).join("")}</div>
      <div class="kv"><span>Regions you outlined</span><b>${nreg}</b></div>
      <h3>Download</h3>
      <button class="ghost" id="dcsv">Answers (CSV)</button> <button class="ghost" id="dgeo" ${nreg ? "" : "disabled"}>Regions (GeoJSON)</button>
      <button class="primary" id="vagain" style="margin-top:16px">Review the cases again</button>
      <button class="ghost" id="vnew" style="margin-top:8px">New session</button>`;
    el.querySelector("#dcsv").addEventListener("click", () => download("vexai_validation.csv", toCSV(L), "text/csv"));
    el.querySelector("#dgeo").addEventListener("click", () => download("vexai_regions.geojson", JSON.stringify(toGeoJSON(L), null, 1), "application/geo+json"));
    el.querySelector("#vagain").addEventListener("click", () => { V.finished = false; vsave(); renderList(); select(L[0]); });
    el.querySelector("#vnew").addEventListener("click", () => { V = { types: null, order: [], ans: {}, finished: false }; vsave(); renderList(); renderValidate(); redraw(); });
  }
  function toCSV(L) {
    const q = v => `"${String(v == null ? "" : v).replace(/"/g, '""')}"`;
    const head = ["case", "slide", "reference_label", "model_answer", "q1_map_highlights_regions", "q2_map_marks_irrelevant_areas",
                  "q3_percent_detected", "q4_wants_to_outline", "n_regions", "comments"];
    const rows = L.map((s, i) => { const a = vans(s); return [i + 1, s.id, s.label, GNAME[s.pred], a.q1, a.q2, a.q3, a.q4, a.regions.length, a.comments].map(q).join(","); });
    return [head.join(","), ...rows].join("\n");
  }
  function toGeoJSON(L) {
    const rgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
    const features = [];
    L.forEach(s => vans(s).regions.forEach((r, i) => {
      const lab = VLABELS.find(l => l.key === r.label) || VLABELS[0];
      features.push({ type: "Feature", id: `${s.id}_R${i + 1}`,
        geometry: { type: "Polygon", coordinates: [[...r.pts, r.pts[0]]] },
        properties: { objectType: "annotation", slide: s.id, classification: { name: lab.name, color: rgb(lab.color) }, comment: r.comment || "" } });
    }));
    return { type: "FeatureCollection", features };
  }
  function download(name, text, type) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
})();
