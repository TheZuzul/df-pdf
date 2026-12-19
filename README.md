# DF Pdf

Lecteur **minimaliste** de « livres dont vous êtes le héros » au format PDF, pour téléphone,
tablette (Android) et ordinateur (page HTML autonome).

*A minimalist, offline PDF reader for gamebooks (Android + standalone HTML). French UI. GPL-3.0.*

## Ce que fait l'application

1. Ouvre des PDF et suit leurs **hyperliens internes** (renvois entre paragraphes), en
   positionnant l'écran sur le paragraphe visé.
2. Garde les **5 derniers liens suivis** et les propose dans le menu (« § 245 — p. 87 »).
3. Se souvient des **livres ouverts** (bibliothèque) et, pour chacun, de ses 5 derniers liens
   et de la position de lecture. Au lancement, le dernier livre se rouvre là où vous l'avez laissé.
4. Permet de **parcourir librement** le PDF (défilement continu, saut à une page).
5. **Zoom** : pincement à deux doigts, Ctrl + molette, ou boutons − / + / Largeur du menu.
   En zoom, le défilement reste vertical : la position latérale ne bouge que pour un geste
   franchement horizontal (ou en glissant à la souris).
6. **Mode sombre** : passe le pdf en dark mode, idéal pour lire dans le noir au lit sous la couette comme quand on avait 8 ans.
   Les illustrations gardent leurs couleurs d'origine ; un interrupteur (menu › Affichage)
   permet de tout inverser, utile pour les livres scannés.

Chaque page, couverture comprise, s'ouvre à la largeur de l'écran.
Toucher la page en dehors d'un lien affiche ou masque les barres du téléphone / de la tablette.
Quand le menu est ouvert, le livre en arrière-plan ne bouge plus.

Le menu est **masqué par défaut** : un petit bouton rond discret en haut à droite l'ouvre.
Bouton Retour d'Android : ferme le menu, sinon revient à l'endroit d'où vous avez suivi le
dernier lien, sinon quitte l'application.

Rien d'autre : pas de feuille de personnage, de notes, de dés…

## Vie privée

- **Aucun accès réseau.** PDF.js et toutes ses ressources sont intégrés à la page.
  L'APK ne demande **aucune permission** (pas même INTERNET) ; la WebView bloque les
  chargements réseau, Safe Browsing et l'envoi de métriques sont désactivés.
- **Aucune collecte de données.** Les livres et l'historique restent dans l'appareil
  (IndexedDB / localStorage de l'application). Sauvegarde cloud Android désactivée.
- Les liens externes (http…) contenus dans un PDF sont ignorés.

## Contenu du dépôt

```
web/                  code de l'application (index.html, app.js, style.css)
tools/build.mjs       assemble la page autonome dist/DF-Pdf.html + copie dans l'APK
tools/icon.svg        icône (convertie en PNG par build.mjs)
tools/make_test_pdf.py  génère un petit livre-jeu de test (reportlab)
android/              projet Android (une activité WebView, sans dépendance)
.github/workflows/    construction automatique (HTML + APK) sur GitHub
```

## Construire

Prérequis : Node.js ≥ 18 et `rsvg-convert` (paquet `librsvg2-bin`).

```sh
npm ci
node tools/build.mjs        # → dist/DF-Pdf.html et android/app/src/main/assets/index.html
```

**Version ordinateur** : ouvrez `dist/DF-Pdf.html` dans Firefox, Chrome ou Edge
(double-clic ; fonctionne depuis le disque, sans serveur).

**APK** : après l'étape ci-dessus, ouvrez le dossier `android/` dans Android Studio, ou :

```sh
cd android && ./gradlew assembleDebug   # → app/build/outputs/apk/debug/app-debug.apk
```

**Sur GitHub** : chaque push sur `main` lance le workflow `build`, qui publie l'APK et la
page HTML dans la Release `v<version>` (version lue dans `package.json`) ; ils sont aussi
dans *Actions › (dernière exécution) › Artifacts*.

**Télécharger** : https://github.com/TheZuzul/df-pdf/releases/latest

### APK signé (facultatif)

Sans clé, le workflow produit un APK de débogage, installable pour tester. Pour un APK de
publication, ajoutez ces secrets au dépôt (*Settings › Secrets and variables › Actions*) :

| Secret | Contenu |
|---|---|
| `DFPDF_KEYSTORE_B64` | le fichier `.jks` encodé en base64 (`base64 -w0 dfpdf.jks`) |
| `DFPDF_KEYSTORE_PASSWORD` | mot de passe du keystore |
| `DFPDF_KEY_ALIAS` | alias de la clé (par défaut `dfpdf`) |
| `DFPDF_KEY_PASSWORD` | mot de passe de la clé (par défaut celui du keystore) |

Créer une clé : `keytool -genkeypair -v -keystore dfpdf.jks -alias dfpdf -keyalg RSA -keysize 4096 -validity 10000`

## Notes techniques

- Les livres ouverts sont **copiés** dans le stockage interne de l'application (IndexedDB) pour
  pouvoir être rouverts depuis la bibliothèque ; ✕ dans la bibliothèque les supprime.
  La bibliothèque garde au plus 30 livres.
- Android ≥ 7.0. Sur Android, « Ouvrir avec… › DF Pdf » depuis un gestionnaire de fichiers fonctionne aussi.
- Rendu paresseux : seules les pages proches de l'écran sont dessinées (gros PDF scannés).
- Raccourcis ordinateur : Échap (menu), Ctrl + / Ctrl − / Ctrl 0 (zoom), Alt ← ou Retour arrière
  (revenir avant le dernier lien), Ctrl O (ouvrir).

## Licence

DF Pdf est un logiciel libre distribué sous **GNU GPL v3 ou ultérieure** (voir `LICENSE`).
Composants tiers : voir `THIRD-PARTY.md` (PDF.js, Apache 2.0).

« Défis Fantastiques » est une collection publiée par Gallimard Jeunesse ; ce projet n'y est
pas affilié. L'icône est une création originale.
