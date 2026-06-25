# GDSS Product Extractor

Hackathon prototype for auto-filling an Item Master Database (IMDB) from product packaging images.

## What It Includes

- API Vision mode using fixed `gemini-2.5-flash-lite`.
- Local Pipeline mode using resize -> PaddleOCR -> pyzbar barcode -> Ollama parser model.
- Local pyzbar/ZBar scanning and GS1 check-digit validation in both extraction modes.
- One-time Gemini key setup saved locally in `config.json`.
- Phone camera capture page with QR code.
- Live rear-camera preview with multi-frame capture and standard-photo fallback.
- Multi-batch image grouping with sequential, one-per-product, and all-in-one strategies.
- Visual split, merge, remove, parallel extraction, and single-product retry controls.
- Automatic Gemini retries with backoff for temporary capacity, rate-limit, and gateway failures.
- SQLite IMDB persistence in `imdb.sqlite3`.
- Search / view all saved IMDB records.
- Duplicate prevention by barcode or normalized brand/type/weight/package/manufacturer key.
- Review/edit UI before export.
- CSV export with barcode preserved as an Excel-safe string.

## First-Time Setup

Install Python 3.10+.

Then run:

```text
setup_all.bat
```

The setup script asks which mode to install:

```text
1. API Vision only
   Smaller install. Uses Gemini API plus local barcode scanning and HTTPS live-phone capture.
   No PaddleOCR/Ollama/model setup.

2. API Vision + Local Pipeline
   Larger install. Adds PaddleOCR/PaddlePaddle, Ollama check/install,
   and creates `mymodel` if `models\Modelfile` exists.

When installing the Local Pipeline, choose the Paddle runtime for that computer:

- CPU Paddle: portable default for most computers.
- GPU Paddle: use only on NVIDIA/CUDA machines where Paddle GPU is known to work.
```

Approximate size:

- API Vision only: about 80-180 MB of Python dependencies.
- Full Local Pipeline: about 700 MB - 1.5 GB of Python downloads, plus the packaged GGUF model and caches.
- Current packaged GGUF model is about 4.8 GB.

## Run The App

```text
run_windows.bat
```

The launcher starts the server and opens `http://127.0.0.1:8765` automatically.

## API Vision Setup

In the app, use the **Gemini API setup** card once.

The model is fixed:

```text
gemini-2.5-flash-lite
```

Users do not need to choose a provider or model.

API Vision also attempts to decode the barcode locally from the selected images. The app reconciles that
scanner result with Gemini's extracted barcode and flags disagreements for review.

## Local Pipeline Setup

Local mode needs:

- PaddleOCR / PaddlePaddle
- Pillow
- pyzbar and zbar runtime
- Ollama
- `mymodel` parser model

From the app, open **Local Settings**, choose **CPU** or **GPU** under Paddle runtime,
then click **Install Local Pipeline**. The setup log is shown in the browser, so you do not
need to run PowerShell manually for local repairs.

The packaged model files live in:

```text
models/
  gemma-4-E4B-it-UD-Q4_K_XL.gguf
  Modelfile
```

To recreate the Ollama model manually:

```text
setup_model.bat
```

## Phone Capture

The desktop app shows a QR code. Scan it on a phone connected to the same Wi-Fi. Each captured product is sent to the desktop queue automatically.

If the phone cannot connect, allow Python through Windows Firewall on private networks.

`setup_all.bat` installs Cloudflared for live camera access. After setup, press **Start HTTPS Camera Link**,
then scan the refreshed QR code. Use `setup_secure_phone.bat` only as a repair fallback. The temporary Cloudflare URL uses trusted
HTTPS and exposes only the phone page, its static assets, and product submission endpoint. The standard
LAN camera-photo input remains available when a tunnel is not running.

## Data Files

- `config.json`: saved Gemini API key.
- `imdb.sqlite3`: local IMDB database.
- `downloads/`: exported CSV files.

Do not commit/share `config.json` if it contains a real API key.
