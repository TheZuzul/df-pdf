// Construit la page autonome DF-Pdf.html (ordinateur) et la copie dans le projet Android.
// Usage : node tools/build.mjs     (après « npm install »)
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const P = (...a) => path.join(root, ...a);
const pdfjs = P("node_modules/pdfjs-dist");
const b64 = (f) => fs.readFileSync(f).toString("base64");
const res = (id, file) => `<script type="application/octet-stream" id="${id}">${b64(file)}</script>\n`;

let resources = "";
resources += res("r:pdf", path.join(pdfjs, "legacy/build/pdf.min.mjs"));
// Le worker est converti en script « classique » : les workers modules issus d'un blob
// sont refusés quand la page est ouverte depuis le disque (file://).
{
  let w = fs.readFileSync(path.join(pdfjs, "legacy/build/pdf.worker.min.mjs"), "utf8");
  const n = (w.match(/import\.meta\.url/g) || []).length;
  w = w.replaceAll("import.meta.url", "self.location.href")
       .replace(/export\s*\{\s*WorkerMessageHandler\s*\};?\s*(\/\/# sourceMappingURL=.*)?\s*$/, "self.pdfjsWorker={WorkerMessageHandler};");
  if (/\bexport\s*\{/.test(w.slice(-300)) || /^\s*import\s/m.test(w)) throw new Error("worker PDF.js : conversion impossible");
  resources += `<script type="application/octet-stream" id="r:worker">${Buffer.from(w).toString("base64")}</script>\n`;
  console.log(`worker : ${n} import.meta remplacés`);
}
for (const w of ["openjpeg.wasm", "jbig2.wasm"]) resources += res("r:wasm/" + w, path.join(pdfjs, "wasm", w));
for (const f of fs.readdirSync(path.join(pdfjs, "standard_fonts")))
  if (/\.(pfb|ttf)$/.test(f)) resources += res("r:fonts/" + f, path.join(pdfjs, "standard_fonts", f));

// Icônes (rsvg-convert requis)
const png = (size, out) => execFileSync("rsvg-convert", ["-w", String(size), "-h", String(size), P("tools/icon.svg"), "-o", out]);
fs.mkdirSync(P("dist"), { recursive: true });
png(96, P("dist/favicon.png"));
const icon = "data:image/png;base64," + b64(P("dist/favicon.png"));
const dens = { mdpi: 48, hdpi: 72, xhdpi: 96, xxhdpi: 144, xxxhdpi: 192 };
for (const [d, s] of Object.entries(dens)) {
  const dir = P("android/app/src/main/res", "mipmap-" + d);
  fs.mkdirSync(dir, { recursive: true });
  png(s, path.join(dir, "ic_launcher.png"));
}
png(512, P("dist/icon-512.png"));

const version = JSON.parse(fs.readFileSync(P("package.json"))).version;
let html = fs.readFileSync(P("web/index.html"), "utf8")
  .replaceAll("/*ICON*/", icon)
  .replace("/*CSS*/", () => fs.readFileSync(P("web/style.css"), "utf8"))
  .replace("<!--RESOURCES-->", () => resources)
  .replace("/*APP*/", () => fs.readFileSync(P("web/app.js"), "utf8").replace(/<\/script/gi, "<\\/script"))
  .replace("<title>DF Pdf</title>", `<title>DF Pdf</title>\n<meta name="generator" content="DF Pdf ${version}">`);

fs.writeFileSync(P("dist/DF-Pdf.html"), html);
const assets = P("android/app/src/main/assets");
fs.mkdirSync(assets, { recursive: true });
fs.writeFileSync(path.join(assets, "index.html"), html);
console.log(`DF-Pdf.html : ${(html.length / 1e6).toFixed(2)} Mo (v${version})`);
