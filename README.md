# GDSS Product Extractor

An AI-assisted product master data tool that turns product packaging images into structured Item Master Database (IMDB) records.

Built for the GDSS Maverick Hackathon, this app helps teams capture products, extract label details, review/edit the results, prevent duplicate records, search saved products, and export clean CSV files for downstream inventory or retail systems.

## Why This Exists

Product master data entry is slow, repetitive, and error-prone. A single product image can contain brand, item name, weight, manufacturer, barcode, package type, country of origin, and promotional text. This project reduces that manual work by combining vision models, barcode extraction, OCR, local persistence, and a human review workflow.

## Highlights

- **Image-to-IMDB extraction** for product label fields.
- **API Vision mode** using `gemini-2.5-flash-lite` for higher accuracy.
- **Local Pipeline mode** using image resize, PaddleOCR, barcode extraction, and an Ollama parser model for cheaper/offline runs.
- **Phone camera capture** through a QR code, so new products can be added directly from a phone.
- **Review and edit workflow** before saving or exporting.
- **SQLite persistence** for saved product records.
- **IMDB search and view-all records** inside the app.
- **Duplicate prevention** by barcode and normalized product identity.
- **CSV export** with barcodes preserved safely for Excel.
- **Windows setup scripts** for API-only or full local/offline installation.

## Demo Flow

1. Launch the desktop web app.
2. Choose **API Vision** or **Local Pipeline**.
3. Upload product images or scan the QR code to capture a product with a phone.
4. Run extraction.
5. Review and edit the generated fields.
6. Save records to the local IMDB.
7. Search saved products or export them to CSV.

## Architecture

```mermaid
flowchart LR
    A["Product Images"] --> B["Image Resize / Selection"]
    P["Phone Camera"] --> Q["QR Capture Page"]
    Q --> B

    B --> C{"Pipeline Choice"}
    C --> D["API Vision<br/>Gemini 2.5 Flash-Lite"]
    C --> E["Local Pipeline<br/>PaddleOCR + Barcode + Ollama"]

    D --> F["JSON Product Fields"]
    E --> F
    F --> G["Review and Edit"]
    G --> H["SQLite IMDB"]
    H --> I["Search / View Records"]
    H --> J["CSV Export"]
```

## Extracted Fields

The app targets these IMDB fields:

- `barcode`
- `category_type`
- `segment_type`
- `manufacturer`
- `brand`
- `product_name`
- `weight_and_unit`
- `packaging_type`
- `country_of_origin`
- `promotion`

## Quick Start

### 1. Install Python

Install Python 3.10 or newer on Windows.

### 2. Run Setup

```bat
setup_all.bat
```

The setup script asks what you want to install:

```text
1. API Vision only
   Smaller install. Uses Gemini API. No PaddleOCR, Ollama, or local model setup.

2. API Vision + Local Pipeline
   Larger install. Adds PaddleOCR/PaddlePaddle, barcode support, Ollama setup,
   and local parser model support.
```

Approximate setup sizes:

- **API Vision only:** about 80-180 MB of Python dependencies.
- **Full Local Pipeline:** about 700 MB - 1.5 GB of Python dependencies, plus local model files and caches.
- **GGUF parser model:** several GB, depending on the model used.

### 3. Launch The App

```bat
run_windows.bat
```

The launcher starts the local server and opens the app automatically at:

```text
http://127.0.0.1:8765
```

## API Vision Mode

API Vision mode uses:

```text
gemini-2.5-flash-lite
```

The user enters a Gemini API key once in the app. The key is saved locally in `config.json`, which is ignored by Git.

You can also copy `config.example.json` to `config.json` and fill in the key manually.

## Local Pipeline Mode

Local mode is designed for cheaper/offline operation. It uses:

- Pillow image resizing
- PaddleOCR / PaddlePaddle
- pyzbar barcode extraction
- Ollama
- A local `mymodel` parser model

The UI shows whether the local pipeline is ready. If it is locked, use the local setup button in the app or run the full setup option from `setup_all.bat`.

### Local Model

The expected model layout is:

```text
models/
  Modelfile
  gemma-4-E4B-it-UD-Q4_K_XL.gguf
```

The `.gguf` file is not committed to GitHub because it is too large. Place it in `models/`, then run:

```bat
setup_model.bat
```

## Phone Capture

The app displays a QR code for phone capture. Scan it with a phone on the same Wi-Fi network, take product images, and send them directly to the desktop app.

If the phone cannot connect:

- make sure both devices are on the same network,
- allow Python through Windows Firewall on private networks,
- check that the desktop app is still running.

## Project Structure

```text
gdss-extractor-app/
  public/
    index.html        Main desktop UI
    app.css           Main UI styling
    app.js            Main UI behavior
    phone.html        Phone capture page
    phone.css         Phone UI styling
    phone.js          Phone capture behavior
  models/
    Modelfile         Ollama model definition
    README.md         Local model placement notes
  downloads/          CSV export folder
  server.py           Local HTTP server and extraction API
  requirements.txt    Base dependencies
  requirements-local.txt
                     Optional local pipeline dependencies
  setup_all.bat       First-time setup launcher
  setup_all.ps1       Setup script with API/local install choices
  setup_local.ps1     Local pipeline setup used by the UI
  setup_model.bat     Creates the Ollama parser model
  run_windows.bat     App launcher
  run_windows.ps1     Starts server and opens browser
  PACKAGING.md        Packaging notes
```

## Runtime Files

These files are created locally and should not be committed:

- `config.json` stores the Gemini API key.
- `imdb.sqlite3` stores saved IMDB records.
- `downloads/*.csv` contains exported CSV files.
- `models/*.gguf` contains large local model files.

The `.gitignore` already excludes these.

## Troubleshooting

**Local Pipeline is locked**

Run `setup_all.bat` and choose the full local pipeline option, or use the setup button in the app.

**Ollama model not found**

Place the GGUF model in `models/`, confirm `models/Modelfile` points to it, then run `setup_model.bat`.

**Phone QR opens but upload fails**

Check Windows Firewall and make sure the phone and desktop are on the same Wi-Fi network.

**CSV barcodes look wrong in Excel**

The exporter writes barcodes as Excel-safe strings so leading zeros and long barcode values are preserved.

## GitHub Safety Checklist

Before pushing:

```bat
prepare_for_shipping.bat
git status
```

Confirm these are not staged:

- `config.json`
- `imdb.sqlite3`
- `.venv/`
- `models/*.gguf`
- exported CSV files in `downloads/`

## Publish To GitHub

From the project folder:

```bat
prepare_for_shipping.bat
git init
git add .
git status
git commit -m "Initial GDSS Product Extractor release"
git branch -M main
git remote add origin https://github.com/YOUR_USERNAME/gdss-product-extractor.git
git push -u origin main
```

Before running `git commit`, check `git status` carefully. The app should commit source code, setup scripts, docs, and lightweight templates only.

## License

Add your preferred license before public release.

## Team

GDSS Maverick Hackathon project.
