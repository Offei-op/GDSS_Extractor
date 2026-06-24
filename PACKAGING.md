# Packaging Notes

## Folder To Ship

Package the full `gdss-extractor-app` folder:

```text
gdss-extractor-app/
  server.py
  requirements.txt
  setup_all.bat
  setup_all.ps1
  setup_model.bat
  setup_secure_phone.bat
  setup_secure_phone.ps1
  prepare_for_shipping.bat
  run_windows.bat
  README_FIRST.txt
  README.md
  PACKAGING.md
  public/
  models/
    gemma-4-E4B-it-UD-Q4_K_XL.gguf
    Modelfile
  downloads/
```

Optional runtime files:

```text
config.json      # keep only if intentionally shipping a saved API key
imdb.sqlite3     # keep only if intentionally shipping seed IMDB records
.venv/           # usually do not ship; setup_all.bat recreates it
__pycache__/     # do not ship
```

Before sharing a clean package copy, run:

```text
prepare_for_shipping.bat
```

It removes private/runtime files from that copy.

## Non-Technical User Flow

1. Double-click `setup_all.bat`.
2. Choose setup mode:
   - `1` for API Vision only.
   - `2` for API Vision + Local Pipeline.
3. Double-click `run_windows.bat`.
4. The browser opens automatically.
4. Configure Gemini key once if using API Vision.
5. Use Local Pipeline if offline/private mode is needed.

## Model Setup

The local parser GGUF is only required for Local Pipeline mode. API Vision users do not need it.

`setup_all.bat` creates the Ollama model only when the user chooses full setup and `models\Modelfile` exists.

Manual fallback:

```text
setup_model.bat
```

The app expects the local parser model to be named:

```text
mymodel
```

## Phone Capture

The app binds to `0.0.0.0:8765` so a phone on the same Wi-Fi can connect.

By default, the desktop UI shows a LAN QR code for:

```text
http://<computer-lan-ip>:8765/phone
```

For live phone video, run `setup_secure_phone.bat` once and use **Start HTTPS Camera Link** in the app.
The QR then changes to a temporary trusted `https://...trycloudflare.com/phone` URL. A restricted local
gateway ensures the tunnel cannot access IMDB records, API-key configuration, exports, or desktop actions.

If it fails, allow Python through Windows Firewall on private networks.

## API Key Handling

For the hackathon desktop app, Gemini API key is saved in local `config.json`.

For production, do not ship a shared API key in desktop files. Use a hosted backend that owns the provider key and gives users credits/subscriptions.

## Known Packaging Caveat

PaddleOCR/PaddlePaddle and zbar can be fragile on fresh Windows machines. `setup_all.bat` checks imports and warns when manual setup is still needed. API Vision mode is the simplest path for non-technical users.
