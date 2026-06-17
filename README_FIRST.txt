GDSS Product Extractor

First-time setup:
1. Double-click setup_all.bat
2. Choose setup option:
   - 1 = API Vision only, smaller download
   - 2 = API Vision + Local Pipeline, larger download/model setup
3. Wait for setup to finish
4. Double-click run_windows.bat
5. The app opens automatically in your browser

API Vision mode:
- Works with Python + internet + Gemini API key.
- Configure the Gemini key once inside the app.

Local Pipeline mode:
- Requires PaddleOCR, barcode runtime, Ollama, and the packaged parser model.
- Put your GGUF and Modelfile in the models folder.
- setup_all.bat will create mymodel if models\Modelfile exists.

Phone capture:
- Keep phone and computer on the same Wi-Fi.
- Scan the QR code shown in the desktop app.
- If the phone cannot connect, allow Python through Windows Firewall.
