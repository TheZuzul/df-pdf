/*
 * DF Pdf — lecteur minimaliste de « livres dont vous êtes le héros » en PDF.
 * Copyright (C) 2026 DF Pdf contributors
 *
 * This program is free software: you can redistribute it and/or modify it
 * under the terms of the GNU General Public License as published by the Free
 * Software Foundation, either version 3 of the License, or (at your option)
 * any later version. See the LICENSE file.
 *
 * Aucun accès réseau : PDF.js et ses ressources sont embarqués dans la page.
 */
"use strict";

const pdfjs = await window.DF.loadPdfjs();

/* ---------- constantes ---------- */
const MAX_LINKS = 5;          // derniers liens mémorisés par livre
const MAX_BOOKS = 30;         // taille maximale de la bibliothèque
const ZMIN = 0.5, ZMAX = 5;   // zoom relatif à « largeur de l'écran »
const MAX_CANVAS_PX = 12e6;   // limite mémoire d'un canevas (téléphones)
const KEEP_AROUND = 3;        // pages gardées rendues autour de la page visible
const META_KEY = "dfpdf.meta.v1";

/* ---------- état ---------- */
let doc = null;          // PDFDocumentProxy
let book = null;         // métadonnées du livre courant
let pages = [];          // {el, canvasWrap, links, w, h, rendered, scaleDone, task, text}
let zoom = 1;            // facteur appliqué à la largeur de référence
let baseW = 0;           // largeur CSS d'une page à zoom 1
let backStack = [];      // positions avant chaque lien suivi (session)
let meta = loadMeta();   // { books: {id: {...}}, last: id, prefs: {dark} }
meta.prefs ||= { dark: true };

/* ---------- éléments ---------- */
const $ = (s) => document.querySelector(s);
const viewer = $("#viewer"), pagesEl = $("#pages"), drawer = $("#drawer");
const menuBtn = $("#menuBtn"), scrim = $("#scrim"), welcome = $("#welcome");
const fileInput = $("#file"), pageInd = $("#pageInd"), toast = $("#toast");

/* =====================================================================
 * Stockage : métadonnées dans localStorage, fichiers PDF dans IndexedDB
 * ===================================================================== */
function loadMeta() {
  try { return JSON.parse(localStorage.getItem(META_KEY)) || { books: {}, last: null }; }
  catch { return { books: {}, last: null }; }
}
function saveMeta() {
  try { localStorage.setItem(META_KEY, JSON.stringify(meta)); } catch {}
}
const idb = (() => {
  let p = null;
  const open = () => p ||= new Promise((res, rej) => {
    const r = indexedDB.open("dfpdf", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("files");
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  const tx = async (mode, fn) => {
    const db = await open();
    return new Promise((res, rej) => {
      const t = db.transaction("files", mode);
      const req = fn(t.objectStore("files"));
      t.oncomplete = () => res(req && req.result);
      t.onerror = t.onabort = () => rej(t.error);
    });
  };
  return {
    get: (k) => tx("readonly", (s) => s.get(k)),
    put: (k, v) => tx("readwrite", (s) => s.put(v, k)),
    del: (k) => tx("readwrite", (s) => s.delete(k)),
  };
})();

/* =====================================================================
 * Ouverture d'un livre
 * ===================================================================== */
async function openFile(file) {
  if (!file) return;
  const id = `${file.name}|${file.size}`;
  const buf = new Uint8Array(await file.arrayBuffer());
  let stored = true;
  try { await idb.put(id, new Blob([buf], { type: "application/pdf" })); }
  catch (e) { stored = false; console.warn("IndexedDB", e); }
  const b = meta.books[id] || { id, name: file.name.replace(/\.pdf$/i, ""), page: 1, off: 0, zoom: 1, links: [] };
  b.stored = stored;
  meta.books[id] = b;
  await openBook(b, buf);
}

async function openStored(id) {
  const b = meta.books[id];
  if (!b) return;
  let blob = null;
  try { blob = await idb.get(id); } catch {}
  if (!blob) { showToast("Fichier absent de la mémoire : rouvrez le PDF."); return; }
  await openBook(b, new Uint8Array(await blob.arrayBuffer()));
}

let openSeq = 0;
async function openBook(b, data) {
  const my = ++openSeq;
  closeDrawer();
  await closeDoc();
  showToast("Ouverture…", 60000);
  let d;
  try {
    d = await pdfjs.getDocument({
      data,
      isEvalSupported: false,          // pas d'évaluation de code issu du PDF
      enableScripting: false,
      useWorkerFetch: false,
      disableWorkerRendering: true,
      BinaryDataFactory: window.DF.ResourceFactory,
      wasmUrl: "res:wasm/",
      standardFontDataUrl: "res:fonts/",
      useSystemFonts: false,          // polices standard embarquées, pas d'accès externe
    }).promise;
  } catch (e) {
    console.error(e);
    if (my === openSeq) showToast("Impossible d'ouvrir ce PDF.");
    return;
  }
  if (my !== openSeq) { d.destroy(); return; }   // une autre ouverture a pris le relais
  await closeDoc();
  doc = d;
  book = b;
  b.pages = doc.numPages;
  b.opened = Date.now();
  meta.last = b.id;
  pruneLibrary();
  saveMeta();
  zoom = 1;               // ouverture : page entière en largeur
  b.zoom = 1;
  backStack = [];
  welcome.hidden = true;
  document.title = `${b.name} — DF Pdf`;
  await buildPages();
  goTo(b.page || 1, null, b.off || 0);
  hideToast();
  renderDrawer();
}

async function closeDoc() {
  for (const p of pages) p.task?.cancel();
  pages = [];
  pagesEl.textContent = "";
  if (doc) { const d = doc; doc = null; try { await d.destroy(); } catch {} }
}

function pruneLibrary() {
  const list = Object.values(meta.books).sort((a, b) => (b.opened || 0) - (a.opened || 0));
  for (const b of list.slice(MAX_BOOKS)) { delete meta.books[b.id]; idb.del(b.id).catch(() => {}); }
}

/* =====================================================================
 * Mise en page continue + rendu paresseux
 * ===================================================================== */
let io = null;

async function buildPages() {
  const first = await doc.getPage(1);
  // Dimensions supposées des pages pas encore lues : celles de la page 2 (page de texte),
  // pas celles de la couverture.
  const second = doc.numPages > 1 ? await doc.getPage(2) : first;
  const vp1 = first.getViewport({ scale: 1 }), vp2 = second.getViewport({ scale: 1 });
  computeBaseWidth();
  const frag = document.createDocumentFragment();
  for (let i = 1; i <= doc.numPages; i++) {
    const el = document.createElement("div");
    el.className = "page";
    el.dataset.n = i;
    const wrap = document.createElement("div");
    wrap.className = "cv";
    const links = document.createElement("div");
    links.className = "links";
    el.append(wrap, links);
    frag.append(el);
    const known = i === 1 ? [first, vp1] : i === 2 ? [second, vp2] : [null, vp2];
    pages.push({ n: i, el, wrap, links, w: known[1].width, h: known[1].height, sized: i <= 2, proxy: known[0],
                 rendered: 0, task: null, linksDone: false, text: null });
  }
  pagesEl.append(frag);
  computeBaseWidth();   // la barre de défilement a pu apparaître
  layout();
  io?.disconnect();
  io = new IntersectionObserver(onIntersect, { root: viewer, rootMargin: "150% 0px" });
  pages.forEach((p) => io.observe(p.el));
  sizeAllPages();   // en arrière-plan : vraies dimensions de chaque page
}

function computeBaseWidth() {
  const avail = viewer.clientWidth;   // largeur réellement visible (hors barre de défilement)
  // Téléphone / tablette en portrait : page entière à la largeur de l'écran.
  // Grand écran : page lisible, limitée en largeur.
  baseW = avail < 700 ? avail : Math.min(avail - 32, 900);
  lastW = avail;
}

function pageCssSize(p) {
  const w = baseW * zoom;           // chaque page (texte ou couverture) occupe toute la largeur
  return { w, h: w * (p.h / p.w) };
}

function layout() {
  for (const p of pages) {
    const { w, h } = pageCssSize(p);
    p.el.style.width = w + "px";
    p.el.style.height = h + "px";
  }
}

async function sizeAllPages() {
  const myDoc = doc;
  for (const p of pages) {
    if (doc !== myDoc) return;
    if (p.sized) continue;
    try {
      const pr = await doc.getPage(p.n);
      if (doc !== myDoc) return;
      p.proxy = pr;
      const vp = pr.getViewport({ scale: 1 });
      p.sized = true;
      if (Math.abs(vp.width - p.w) > 0.5 || Math.abs(vp.height - p.h) > 0.5) {
        const before = p.el.offsetTop < viewer.scrollTop ? p.el.offsetHeight : null;
        p.w = vp.width; p.h = vp.height;
        const { w, h } = pageCssSize(p);
        p.el.style.width = w + "px"; p.el.style.height = h + "px";
        if (before !== null) viewer.scrollTop += p.el.offsetHeight - before;
        p.rendered = 0;
      }
    } catch {}
  }
}

const visible = new Set();
function onIntersect(entries) {
  for (const e of entries) {
    const n = +e.target.dataset.n;
    if (e.isIntersecting) visible.add(n); else visible.delete(n);
  }
  scheduleRender();
}

let renderQueued = false;
function scheduleRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => { renderQueued = false; renderVisible(); });
}

function currentPageNum() {
  const mid = viewer.scrollTop + viewer.clientHeight * 0.35;
  // recherche dichotomique sur offsetTop
  let lo = 0, hi = pages.length - 1;
  while (lo < hi) {
    const m = (lo + hi + 1) >> 1;
    if (pages[m].el.offsetTop <= mid) lo = m; else hi = m - 1;
  }
  return lo + 1;
}

function renderVisible() {
  if (!doc) return;
  const cur = currentPageNum();
  const want = [...visible].sort((a, b) => Math.abs(a - cur) - Math.abs(b - cur));
  for (const n of want) renderPage(pages[n - 1]);
  // libère la mémoire des pages éloignées
  for (const p of pages) {
    if (p.rendered && Math.abs(p.n - cur) > KEEP_AROUND && !visible.has(p.n)) {
      p.task?.cancel(); p.task = null;
      p.wrap.textContent = ""; p.rendered = 0;
    }
  }
}

async function renderPage(p) {
  const { w } = pageCssSize(p);
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  let target = w * dpr;
  const pdfScaleWanted = target / p.w;
  // borne le nombre de pixels du canevas
  const px = (p.w * pdfScaleWanted) * (p.h * pdfScaleWanted);
  const scale = px > MAX_CANVAS_PX ? pdfScaleWanted * Math.sqrt(MAX_CANVAS_PX / px) : pdfScaleWanted;
  const mode = renderMode();
  if (p.rendered && p.mode === mode && Math.abs(p.rendered - scale) / scale < 0.02) return;
  if (p.task) { if (p.taskScale === scale && p.taskMode === mode) return; p.task.cancel(); }
  const myDoc = doc;
  try {
    const pr = p.proxy || (p.proxy = await doc.getPage(p.n));
    if (doc !== myDoc) return;
    const vp = pr.getViewport({ scale });
    const canvas = document.createElement("canvas");
    canvas.width = Math.floor(vp.width);
    canvas.height = Math.floor(vp.height);
    p.taskScale = scale; p.taskMode = mode;
    p.task = pr.render({ canvas, canvasContext: canvas.getContext("2d"), viewport: vp, recordImages: mode === "img" });
    await p.task.promise;
    p.task = null;
    if (doc !== myDoc) return;
    if (mode === "img") darkKeepImages(canvas, pr.imageCoordinates);
    p.wrap.textContent = "";
    p.wrap.append(canvas);
    p.rendered = scale; p.mode = mode;
    if (!p.linksDone) await buildLinks(p, pr);
  } catch (e) {
    p.task = null;
    if (e?.name !== "RenderingCancelledException") console.warn("rendu p." + p.n, e);
  }
}

/* Mode sombre :
 *  - "inv" : toute la page est inversée par un filtre CSS (texte et illustrations) ;
 *  - "img" : la page est inversée dans le canevas, puis les illustrations sont
 *            recopiées dans leurs couleurs d'origine (positions fournies par PDF.js).
 * Une page entièrement scannée est une seule image : elle reste alors claire. */
function renderMode() {
  if (meta.prefs.dark === false) return "light";
  return meta.prefs.darkImg === false ? "inv" : "img";
}
function darkKeepImages(canvas, coords) {
  const W = canvas.width, H = canvas.height;
  const orig = document.createElement("canvas");
  orig.width = W; orig.height = H;
  orig.getContext("2d").drawImage(canvas, 0, 0);
  const ctx = canvas.getContext("2d");
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.filter = "invert(.88) hue-rotate(180deg)";
  ctx.drawImage(orig, 0, 0);
  ctx.filter = "none";
  if (coords && coords.length) {
    ctx.beginPath();
    for (let i = 0; i + 5 < coords.length; i += 6) {
      // trois sommets du parallélogramme de l'image (fractions du canevas)
      const ax = coords[i] * W, ay = coords[i + 1] * H;
      const bx = coords[i + 2] * W, by = coords[i + 3] * H;
      const cx = coords[i + 4] * W, cy = coords[i + 5] * H;
      if (Math.abs((cx - ax) * (by - ay) - (cy - ay) * (bx - ax)) < 64) continue;  // trop petit
      ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.lineTo(bx + cx - ax, by + cy - ay); ctx.lineTo(cx, cy); ctx.closePath();
    }
    ctx.clip();
    ctx.drawImage(orig, 0, 0);
  }
  ctx.restore();
  orig.width = orig.height = 0;   // libère la mémoire
}

/* =====================================================================
 * Hyperliens internes
 * ===================================================================== */
async function buildLinks(p, pr) {
  p.linksDone = true;
  let annots = [];
  try { annots = await pr.getAnnotations({ intent: "display" }); } catch { return; }
  const vp = pr.getViewport({ scale: 1 });
  for (const a of annots) {
    if (a.subtype !== "Link" || !a.dest) continue;   // liens externes ignorés : pas d'Internet
    const [x1, y1] = vp.convertToViewportPoint(a.rect[0], a.rect[1]);
    const [x2, y2] = vp.convertToViewportPoint(a.rect[2], a.rect[3]);
    const L = Math.min(x1, x2), T = Math.min(y1, y2);
    const W = Math.abs(x2 - x1), H = Math.abs(y2 - y1);
    const el = document.createElement("a");
    el.className = "lnk";
    el.href = "#";
    el.style.left = (L / vp.width * 100) + "%";
    el.style.top = (T / vp.height * 100) + "%";
    el.style.width = (W / vp.width * 100) + "%";
    el.style.height = (H / vp.height * 100) + "%";
    el.addEventListener("click", (ev) => { ev.preventDefault(); followLink(p, pr, a); });
    p.links.append(el);
  }
}

async function resolveDest(dest) {
  let d = dest;
  if (typeof d === "string") d = await doc.getDestination(d);
  if (!Array.isArray(d) || !d.length) return null;
  const ref = d[0];
  let pageIndex;
  if (Number.isInteger(ref)) pageIndex = ref;
  else if (ref && typeof ref === "object") pageIndex = await doc.getPageIndex(ref);
  else return null;
  // position verticale dans la page (XYZ / FitH / FitBH / FitR)
  let top = null;
  const kind = d[1]?.name;
  if (kind === "XYZ") top = d[3];
  else if (kind === "FitH" || kind === "FitBH") top = d[2];
  else if (kind === "FitR") top = d[5];
  return { page: pageIndex + 1, top: typeof top === "number" ? top : null };
}

async function linkLabel(p, pr, rect) {
  try {
    if (!p.text) p.text = await pr.getTextContent();
    const [rx1, ry1, rx2, ry2] = [Math.min(rect[0], rect[2]), Math.min(rect[1], rect[3]),
                                  Math.max(rect[0], rect[2]), Math.max(rect[1], rect[3])];
    const parts = [];
    for (const it of p.text.items) {
      if (!it.str) continue;
      const x = it.transform[4], y = it.transform[5];
      const h = it.height || Math.hypot(it.transform[2], it.transform[3]);
      const cy = y + h * 0.35;
      if (cy >= ry1 - 1 && cy <= ry2 + 1 && x + it.width >= rx1 - 1 && x <= rx2 + 1) {
        // ne garde que la partie de la chaîne recouverte par le lien
        const n = it.str.length, cw = it.width / Math.max(n, 1);
        const a = Math.max(0, Math.floor((rx1 - x) / cw + 0.3));
        const b = Math.min(n, Math.ceil((rx2 - x) / cw - 0.3));
        parts.push(it.str.slice(a, Math.max(a, b)));
      }
    }
    const s = parts.join(" ").replace(/\s+/g, " ").replace(/[\s.,;:!?)»]+$/, "").trim();
    const num = s.match(/(\d+)\D{0,2}$/);          // « rendez-vous au 245 » → « § 245 »
    if (num) return "§ " + num[1];
    return s.length > 40 ? s.slice(0, 39) + "…" : s;
  } catch { return ""; }
}

async function followLink(p, pr, a) {
  const target = await resolveDest(a.dest).catch(() => null);
  if (!target) { showToast("Lien sans destination."); return; }
  backStack.push(savePosition());
  if (backStack.length > 50) backStack.shift();
  goTo(target.page, target.top);
  const label = await linkLabel(p, pr, a.rect);
  rememberLink({ label, page: target.page, top: target.top, from: p.n });
  highlightTarget(target, label);
}

/* Met en évidence le numéro du paragraphe d'arrivée (ou, à défaut, la ligne visée). */
let hlEl = null;
async function highlightTarget(t, label) {
  hlEl?.remove(); hlEl = null;
  const p = pages[t.page - 1];
  if (!p || !doc) return;
  try {
    const pr = p.proxy || (p.proxy = await doc.getPage(t.page));
    const vp = pr.getViewport({ scale: 1 });
    const num = (label || "").match(/\d+/)?.[0];
    let box = null;
    if (num) {
      if (!p.text) p.text = await pr.getTextContent();
      const exact = new RegExp(`^\\D{0,2}${num}\\D{0,2}$`), inside = new RegExp(`(^|\\D)${num}(\\D|$)`);
      let best = null, bestD = Infinity;
      for (const pass of [exact, inside]) {
        for (const it of p.text.items) {
          const str = it.str || "";
          if (!pass.test(str.trim())) continue;
          const h = it.height || Math.hypot(it.transform[2], it.transform[3]) || 10;
          const x0 = it.transform[4], y0 = it.transform[5];
          // distance à la destination : on préfère un numéro juste sous le haut visé
          const d = t.top == null ? 0 : Math.abs(y0 + h - t.top) + (y0 + h > t.top + 24 ? 500 : 0);
          if (d >= bestD) continue;
          let x = x0, w = it.width;
          if (pass === inside) {
            const i = str.search(inside) + (/\d/.test(str[str.search(inside)]) ? 0 : 1);
            const cw = it.width / Math.max(str.length, 1);
            x = x0 + i * cw; w = num.length * cw;
          }
          bestD = d; best = { x, y: y0, w, h };
        }
        if (best) break;
      }
      if (best && (t.top == null || bestD < 400)) box = best;
    }
    const el = document.createElement("div");
    if (box) {
      const [ax, ay] = vp.convertToViewportPoint(box.x, box.y + box.h);
      const [bx, by] = vp.convertToViewportPoint(box.x + box.w, box.y - box.h * 0.25);
      const pad = Math.max(4, box.h * 0.35);
      const L = Math.min(ax, bx) - pad, T = Math.min(ay, by) - pad;
      el.className = "hl";
      el.style.left = (L / vp.width * 100) + "%";
      el.style.top = (T / vp.height * 100) + "%";
      el.style.width = ((Math.abs(bx - ax) + 2 * pad) / vp.width * 100) + "%";
      el.style.height = ((Math.abs(by - ay) + 2 * pad) / vp.height * 100) + "%";
    } else if (t.top != null) {
      const [, ty] = vp.convertToViewportPoint(0, t.top);
      el.className = "hl band";
      el.style.top = (ty / vp.height * 100) + "%";
    } else return;
    p.el.append(el);
    hlEl = el;
  } catch (e) { console.warn("repère", e); }
}

function rememberLink(l) {
  if (!book) return;
  const key = (x) => `${x.page}:${x.top == null ? "" : Math.round(x.top)}`;
  book.links = [l, ...(book.links || []).filter((x) => key(x) !== key(l))].slice(0, MAX_LINKS);
  saveMeta();
  renderDrawer();
}

/* =====================================================================
 * Navigation et position
 * ===================================================================== */
function goTo(pageNum, pdfTop = null, frac = 0) {
  const p = pages[Math.max(1, Math.min(pageNum, pages.length)) - 1];
  if (!p) return;
  let y = p.el.offsetTop;
  if (pdfTop != null) {
    const { h } = pageCssSize(p);
    y += Math.max(0, (p.h - pdfTop) / p.h * h) - 48;  // PDF : origine en bas
  } else {
    y += frac * p.el.offsetHeight - (frac ? 0 : 8);
  }
  viewer.scrollTop = Math.max(0, y);
  scheduleRender();
}

function savePosition() {
  const n = currentPageNum(), p = pages[n - 1];
  const off = p ? (viewer.scrollTop - p.el.offsetTop) / p.el.offsetHeight : 0;
  return { page: n, off: Math.max(0, off), left: viewer.scrollLeft };
}

function goBack() {
  const pos = backStack.pop();
  if (!pos) return false;
  goTo(pos.page, null, pos.off);
  viewer.scrollLeft = pos.left || 0;
  renderDrawer();
  return true;
}

let saveTimer = 0, indTimer = 0;
viewer.addEventListener("scroll", () => {
  if (!doc) return;
  scheduleRender();
  const n = currentPageNum();
  pageInd.textContent = `${n} / ${pages.length}`;
  pageInd.classList.add("show");
  clearTimeout(indTimer);
  indTimer = setTimeout(() => pageInd.classList.remove("show"), 900);
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    if (!book) return;
    const pos = savePosition();
    book.page = pos.page; book.off = pos.off;
    saveMeta();
  }, 400);
}, { passive: true });

/* =====================================================================
 * Zoom : pincement (tactile), Ctrl + molette, boutons du menu
 * ===================================================================== */
function setZoom(z, cx = viewer.clientWidth / 2, cy = viewer.clientHeight / 2) {
  if (!doc) return;
  z = Math.max(ZMIN, Math.min(ZMAX, z));
  const r = z / zoom;
  if (Math.abs(r - 1) < 1e-3) return;
  const ax = viewer.scrollLeft + cx, ay = viewer.scrollTop + cy;
  const padTop = pagesEl.offsetTop;
  zoom = z;
  layout();
  viewer.scrollLeft = Math.max(0, ax * r - cx);
  viewer.scrollTop = Math.max(0, (ay - padTop) * r + padTop - cy);
  updateZoomLabel();
  scheduleRender();
}

/* Lecture verticale en zoom : le défilement natif est vertical seulement (touch-action: pan-y).
 * Le déplacement latéral n'est pris en compte que pour un geste nettement horizontal :
 * la position horizontale reste « gelée » pendant la lecture. */
let hpan = null;
const HPAN_START = 22;   // px de mouvement horizontal avant de déverrouiller
viewer.addEventListener("touchstart", (e) => {
  hpan = e.touches.length === 1 && doc
    ? { x: e.touches[0].clientX, y: e.touches[0].clientY, l: viewer.scrollLeft, mode: null, x0: 0 }
    : null;
}, { passive: true });
viewer.addEventListener("touchmove", (e) => {
  if (!hpan || e.touches.length !== 1) return;
  const dx = e.touches[0].clientX - hpan.x, dy = e.touches[0].clientY - hpan.y;
  if (!hpan.mode) {
    if (Math.abs(dx) > HPAN_START && Math.abs(dx) > 1.6 * Math.abs(dy)) { hpan.mode = "h"; hpan.x0 = dx; }
    else if (Math.abs(dy) > 10) hpan.mode = "v";
  }
  if (hpan.mode === "h") viewer.scrollLeft = hpan.l - (dx - hpan.x0);
}, { passive: true });
viewer.addEventListener("touchend", () => { hpan = null; }, { passive: true });

let pinch = null, pinchEnd = 0;
const dist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
viewer.addEventListener("touchstart", (e) => {
  if (e.touches.length === 2 && doc && !drawer.classList.contains("open")) {
    const rc = viewer.getBoundingClientRect();
    pinch = {
      d0: dist(e.touches), z0: zoom, r: 1,
      cx: (e.touches[0].clientX + e.touches[1].clientX) / 2 - rc.left,
      cy: (e.touches[0].clientY + e.touches[1].clientY) / 2 - rc.top,
    };
    pagesEl.style.transformOrigin = `${viewer.scrollLeft + pinch.cx}px ${viewer.scrollTop + pinch.cy - pagesEl.offsetTop}px`;
  }
}, { passive: true });
viewer.addEventListener("touchmove", (e) => {
  if (!pinch || e.touches.length !== 2) return;
  e.preventDefault();
  const z = Math.max(ZMIN, Math.min(ZMAX, pinch.z0 * dist(e.touches) / pinch.d0));
  pinch.r = z / pinch.z0;
  pagesEl.style.transform = `scale(${pinch.r})`;
}, { passive: false });
const endPinch = (e) => {
  if (!pinch || e.touches.length >= 2) return;
  const { z0, r, cx, cy } = pinch;
  pinch = null;
  pinchEnd = Date.now();
  pagesEl.style.transform = "";
  setZoom(z0 * r, cx, cy);
};
viewer.addEventListener("touchend", endPinch);
viewer.addEventListener("touchcancel", endPinch);

viewer.addEventListener("wheel", (e) => {
  if (!e.ctrlKey || !doc || drawer.classList.contains("open")) return;
  e.preventDefault();
  const rc = viewer.getBoundingClientRect();
  setZoom(zoom * Math.exp(-e.deltaY * 0.0025), e.clientX - rc.left, e.clientY - rc.top);
}, { passive: false });

let rzTimer = 0, lastW = 0;
const viewerRO = new ResizeObserver(() => {
  if (viewer.clientWidth === lastW) return;
  lastW = viewer.clientWidth;
  clearTimeout(rzTimer);
  rzTimer = setTimeout(() => {
    if (!doc) { computeBaseWidth(); return; }
    const pos = savePosition();
    computeBaseWidth();
    layout();
    goTo(pos.page, null, pos.off);
  }, 120);
});
viewerRO.observe(viewer);

/* Toucher la page en dehors d'un lien : affiche / masque les barres système (Android). */
viewer.addEventListener("click", (e) => {
  if (!doc || e.target.closest(".lnk") || Date.now() - pinchEnd < 500) return;
  try { window.DFAndroid?.toggleBars(); } catch {}
});

/* Navigation latérale à la souris : glisser la page (le tactile défile nativement). */
let drag = null;
viewer.addEventListener("pointerdown", (e) => {
  if (e.pointerType !== "mouse" || e.button !== 0 || !doc) return;
  drag = { x: e.clientX, y: e.clientY, l: viewer.scrollLeft, t: viewer.scrollTop, moved: false };
});
window.addEventListener("pointermove", (e) => {
  if (!drag) return;
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  if (!drag.moved && Math.hypot(dx, dy) < 5) return;
  if (!drag.moved) { drag.moved = true; document.body.classList.add("grab"); }
  viewer.scrollLeft = drag.l - dx;
  viewer.scrollTop = drag.t - dy;
});
window.addEventListener("pointerup", () => {
  if (!drag) return;
  const moved = drag.moved;
  drag = null;
  document.body.classList.remove("grab");
  if (moved) {   // pas de clic sur un lien en fin de glissement
    const stop = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
    window.addEventListener("click", stop, { capture: true, once: true });
    setTimeout(() => window.removeEventListener("click", stop, { capture: true }), 0);
  }
});
viewer.addEventListener("dragstart", (e) => e.preventDefault());

/* =====================================================================
 * Menu (masqué par défaut)
 * ===================================================================== */
function openDrawer() {
  renderDrawer();
  document.body.classList.add("menu");      // gèle le livre en arrière-plan
  drawer.classList.add("open"); scrim.classList.add("open"); drawer.setAttribute("aria-hidden", "false");
}
function closeDrawer() {
  document.body.classList.remove("menu");
  drawer.classList.remove("open"); scrim.classList.remove("open"); drawer.setAttribute("aria-hidden", "true");
}
// molette ou glissement sur le voile : aucun effet sur le livre
for (const ev of ["wheel", "touchmove"]) scrim.addEventListener(ev, (e) => e.preventDefault(), { passive: false });
menuBtn.addEventListener("click", () => drawer.classList.contains("open") ? closeDrawer() : openDrawer());
scrim.addEventListener("click", closeDrawer);

function updateZoomLabel() { const z = $("#zLabel"); if (z) z.textContent = Math.round(zoom * 100) + " %"; }

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function renderDrawer() {
  const cur = $("#dCurrent"), links = $("#dLinks"), lib = $("#dLib");
  if (book && doc) {
    cur.innerHTML = `<div class="bookname">${esc(book.name)}</div>
      <div class="row"><label>Page <input id="jump" type="number" min="1" max="${pages.length}" value="${currentPageNum()}" inputmode="numeric"></label>
      <span class="muted">/ ${pages.length}</span>
      ${backStack.length ? `<button id="backBtn" class="ghost" title="Revenir avant le dernier lien">↩ Retour</button>` : ""}</div>
      <div class="row zoom"><button data-z="-">−</button><span id="zLabel"></span><button data-z="+">+</button><button data-z="1" class="ghost">Largeur</button></div>`;
    updateZoomLabel();
    const L = book.links || [];
    links.innerHTML = L.length
      ? L.map((l, i) => `<li><button data-link="${i}"><span class="idx">${i + 1}</span><span class="num">${esc(l.label || "Page " + l.page)}</span><span class="pg">page ${l.page}</span></button></li>`).join("")
      : `<li class="muted empty">Aucun lien suivi pour l'instant.</li>`;
    $("#dLinksSec").hidden = false;
  } else {
    cur.innerHTML = `<div class="muted">Aucun livre ouvert.</div>`;
    $("#dLinksSec").hidden = true;
  }
  const books = Object.values(meta.books).sort((a, b) => (b.opened || 0) - (a.opened || 0));
  const shown = libAll ? books : books.slice(0, LIB_SHOWN);
  lib.innerHTML = books.length
    ? shown.map((b) => `<li class="${book && b.id === book.id ? "cur" : ""}"><button data-book="${esc(b.id)}">
        <span class="lbl">${esc(b.name)}</span><span class="pg">p. ${b.page || 1}${b.pages ? " / " + b.pages : ""}</span></button>
        <button class="del" data-del="${esc(b.id)}" title="Retirer de la bibliothèque" aria-label="Retirer">✕</button></li>`).join("")
      + moreButton(books.length)
    : `<li class="muted empty">Bibliothèque vide.</li>`;
  renderWelcomeLib(books);
}

drawer.addEventListener("click", (e) => {
  const t = e.target.closest("button");
  if (!t) return;
  if (t.dataset.z) {
    const v = t.dataset.z;
    setZoom(v === "+" ? zoom * 1.25 : v === "-" ? zoom / 1.25 : 1);
    viewer.scrollLeft = (viewer.scrollWidth - viewer.clientWidth) / 2;   // centré sur la page
  } else if (t.dataset.link != null) {
    const l = book.links[+t.dataset.link];
    backStack.push(savePosition());
    goTo(l.page, l.top);
    rememberLink(l);           // remonte en tête de liste
    highlightTarget(l, l.label);
    closeDrawer();
  } else if (t.dataset.book) {
    if (book && t.dataset.book === book.id) { closeDrawer(); return; }
    openStored(t.dataset.book);
  } else if (t.dataset.del) {
    removeBook(t.dataset.del);
  } else if (t.id === "backBtn") {
    goBack(); closeDrawer();
  } else if (t.id === "openBtn") {
    fileInput.click();
  }
});
drawer.addEventListener("change", (e) => {
  if (e.target.id === "jump") { const n = +e.target.value; if (n) { goTo(n); closeDrawer(); } }
});

function removeBook(id) {
  const b = meta.books[id];
  if (!b || !confirm(`Retirer « ${b.name} » de la bibliothèque ?`)) return;
  delete meta.books[id];
  idb.del(id).catch(() => {});
  if (meta.last === id) meta.last = null;
  saveMeta();
  if (book && book.id === id) { book = null; closeDoc(); welcome.hidden = false; document.title = "DF Pdf"; }
  renderDrawer();
}

/* ---------- mode sombre (activé par défaut) ---------- */
function applyTheme() {
  const dark = meta.prefs.dark !== false, img = meta.prefs.darkImg !== false;
  document.body.classList.toggle("dark", dark);
  document.body.classList.toggle("imgorig", dark && img);
  document.querySelectorAll(".darkSw").forEach((c) => (c.checked = dark));
  document.querySelectorAll(".imgSw").forEach((c) => (c.checked = img));
  document.querySelectorAll(".imgRow").forEach((r) => (r.hidden = !dark));   // seulement en mode sombre
  if (pages.length) scheduleRender();   // les pages se redessinent dans le nouveau mode
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", dark ? "#121110" : "#cfc9bf");
}
document.addEventListener("change", (e) => {
  if (e.target.classList?.contains("imgSw")) {
    meta.prefs.darkImg = e.target.checked;
    saveMeta(); applyTheme();
    return;
  }
  if (!e.target.classList?.contains("darkSw")) return;
  meta.prefs.dark = e.target.checked;
  saveMeta();
  applyTheme();
  applyMenuButton();
});

/* ---------- bibliothèque : 5 derniers livres, puis « Afficher plus » ---------- */
const LIB_SHOWN = 5;
let libAll = false;
function moreButton(n) {
  if (n <= LIB_SHOWN) return "";
  return `<li class="more"><button class="moreBtn ghost" data-more="1">${libAll ? "Afficher moins" : `Afficher plus (${n - LIB_SHOWN})`}</button></li>`;
}
document.addEventListener("click", (e) => {
  if (!e.target.closest?.("[data-more]")) return;
  libAll = !libAll;
  renderDrawer();
});

/* ---------- bouton du menu : couleur et transparence ---------- */
const BTN_COLORS = ["#c9a24a", "#9c3227", "#3f6b4f", "#3b5a7a", "#ffffff", "#000000"];
function applyMenuButton() {
  const c = meta.prefs.btnColor, a = meta.prefs.btnAlpha;
  const st = menuBtn.style;
  if (c) {
    st.background = c;
    // pictogramme clair ou foncé selon la couleur choisie
    const n = parseInt(c.slice(1), 16), lum = (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
    st.color = lum > 0.6 ? "#111" : "#fff";
  } else { st.background = ""; st.color = ""; }
  st.opacity = a != null ? a : "";
  const cur = c || getComputedStyle(menuBtn).backgroundColor;
  const alpha = a != null ? a : +getComputedStyle(menuBtn).opacity;
  const op = $("#btnOp"), opv = $("#btnOpV");
  if (op) { op.value = Math.round(alpha * 100); opv.textContent = Math.round(alpha * 100) + " %"; }
  document.querySelectorAll(".sw").forEach((b) => b.setAttribute("aria-pressed", b.dataset.c === c));
  const pick = $("#btnPick"); if (pick && c) pick.value = c;
}
$("#btnSet").addEventListener("click", () => {
  const p = $("#btnPanel"), open = p.hidden;
  p.hidden = !open;
  $("#btnSet").setAttribute("aria-expanded", open);
});
$("#btnSwatches").innerHTML = BTN_COLORS.map((c) => `<button class="sw" data-c="${c}" style="background:${c}" aria-label="Couleur ${c}"></button>`).join("");
$("#btnPanel").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  if (b.dataset.c) meta.prefs.btnColor = b.dataset.c;
  else if (b.id === "btnReset") { delete meta.prefs.btnColor; delete meta.prefs.btnAlpha; }
  saveMeta(); applyMenuButton();
});
$("#btnPick").addEventListener("input", (e) => { meta.prefs.btnColor = e.target.value; saveMeta(); applyMenuButton(); });
$("#btnOp").addEventListener("input", (e) => { meta.prefs.btnAlpha = +e.target.value / 100; saveMeta(); applyMenuButton(); });

/* ---------- écran d'accueil ---------- */
function renderWelcomeLib(books) {
  const w = $("#wLib");
  w.innerHTML = (libAll ? books : books.slice(0, LIB_SHOWN)).map((b) => `<li><button data-book="${esc(b.id)}"><span class="lbl">${esc(b.name)}</span><span class="pg">p. ${b.page || 1}</span></button></li>`).join("")
    + moreButton(books.length);
  $("#wLibSec").hidden = !books.length;
}
welcome.addEventListener("click", (e) => {
  const t = e.target.closest("button");
  if (!t) return;
  if (t.dataset.book) openStored(t.dataset.book);
  else if (t.id === "wOpen") fileInput.click();
});

/* ---------- ouverture de fichiers ---------- */
fileInput.addEventListener("change", () => { const f = fileInput.files[0]; fileInput.value = ""; openFile(f); });
window.addEventListener("dragover", (e) => { e.preventDefault(); document.body.classList.add("drag"); });
window.addEventListener("dragleave", (e) => { if (!e.relatedTarget) document.body.classList.remove("drag"); });
window.addEventListener("drop", (e) => {
  e.preventDefault(); document.body.classList.remove("drag");
  const f = [...(e.dataTransfer?.files || [])].find((x) => /pdf$/i.test(x.type) || /\.pdf$/i.test(x.name));
  if (f) openFile(f); else showToast("Déposez un fichier PDF.");
});

/* ---------- clavier (ordinateur) ---------- */
window.addEventListener("keydown", (e) => {
  if (e.target.tagName === "INPUT") return;
  if (e.key === "Escape") { drawer.classList.contains("open") ? closeDrawer() : openDrawer(); }
  else if ((e.ctrlKey || e.metaKey) && (e.key === "+" || e.key === "=")) { e.preventDefault(); setZoom(zoom * 1.25); }
  else if ((e.ctrlKey || e.metaKey) && e.key === "-") { e.preventDefault(); setZoom(zoom / 1.25); }
  else if ((e.ctrlKey || e.metaKey) && e.key === "0") { e.preventDefault(); setZoom(1); }
  else if ((e.altKey && e.key === "ArrowLeft") || e.key === "Backspace") { if (goBack()) e.preventDefault(); }
  else if ((e.ctrlKey || e.metaKey) && e.key === "o") { e.preventDefault(); fileInput.click(); }
});

/* ---------- toast ---------- */
let toastTimer = 0;
function showToast(msg, ms = 2500) {
  toast.textContent = msg; toast.classList.add("show");
  clearTimeout(toastTimer); toastTimer = setTimeout(hideToast, ms);
}
function hideToast() { toast.classList.remove("show"); }

/* =====================================================================
 * Pont Android (bouton retour, fichier reçu par « Ouvrir avec »)
 * ===================================================================== */
window.dfBack = () => {
  if (drawer.classList.contains("open")) { closeDrawer(); return true; }
  return goBack();
};
window.dfOpenUrl = async (url, name) => {
  try {
    const r = await fetch(url);
    const blob = await r.blob();
    await openFile(new File([blob], name || "livre.pdf", { type: "application/pdf" }));
  } catch (e) { console.error(e); showToast("Impossible de lire le fichier reçu."); }
};

/* ---------- démarrage ---------- */
applyTheme();
applyMenuButton();
computeBaseWidth();
renderDrawer();
if (meta.last && meta.books[meta.last]) openStored(meta.last);
window.DF.ready?.();
