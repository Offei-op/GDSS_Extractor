GDSS Product Extractor

First-time setup:
1. Double-click setup_all.bat
2. Choose setup option:
   - 1 = API Vision only, smaller download
   - 2 = API Vision + Local Pipeline, larger download/model setup
     - CPU Paddle = portable default
     - GPU Paddle = NVIDIA/CUDA machines only
3. Wait for setup to finish
4. Double-click run_windows.bat
5. The app opens automatically in your browser
6. For live phone video, click Start HTTPS Camera Link before scanning the QR code

API Vision mode:
- Works with Python + internet + Gemini API key.
- Attempts local barcode scanning and reconciles it with Gemini's result.
- Configure the Gemini key once inside the app.

Local Pipeline mode:
- Requires PaddleOCR, barcode runtime, Ollama, and the packaged parser model.
- Put your GGUF and Modelfile in the models folder.
- setup_all.bat will create mymodel if models\Modelfile exists.
- You can also repair/install Local Pipeline from the app:
  Local Settings -> choose CPU/GPU Paddle runtime -> Install Local Pipeline.

Phone capture:
- Keep phone and computer on the same Wi-Fi.
- setup_all.bat installs the HTTPS tunnel helper.
- Click Start HTTPS Camera Link, then scan the refreshed QR code.
- If the phone cannot connect, allow Python through Windows Firewall.
