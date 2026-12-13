# Composants tiers

DF Pdf embarque, sans modification fonctionnelle, les fichiers suivants du paquet
[`pdfjs-dist`](https://github.com/mozilla/pdf.js) (Mozilla, licence Apache 2.0) :

- `legacy/build/pdf.min.mjs` et `legacy/build/pdf.worker.min.mjs` (le worker est
  converti en script classique par `tools/build.mjs` : `import.meta.url` et
  l'instruction `export` finale sont remplacés) ;
- `wasm/openjpeg.wasm` (OpenJPEG, BSD-2-Clause) et `wasm/jbig2.wasm` (voir les
  fichiers `LICENSE_*` du dossier `wasm/` de pdfjs-dist) ;
- `standard_fonts/` : polices Foxit (BSD) et Liberation (SIL OFL 1.1).

Les textes de licence se trouvent dans `node_modules/pdfjs-dist/` après `npm install`.
La licence Apache 2.0 est compatible avec la GPL-3.0 sous laquelle DF Pdf est distribué.
