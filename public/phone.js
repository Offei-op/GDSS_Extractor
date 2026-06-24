let captured = [];
let mediaStream = null;

const $ = (id) => document.getElementById(id);

function fileToData(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({
      name: file.name || `phone-${Date.now()}.jpg`,
      mime: file.type || "image/jpeg",
      data: reader.result,
    });
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

async function addFiles(files) {
  const images = await Promise.all([...files].map(fileToData));
  captured.push(...images);
  render();
}

function render() {
  $("imageCount").textContent = `${captured.length} image${captured.length === 1 ? "" : "s"}`;
  $("sendButton").disabled = captured.length === 0;
  const grid = $("previewGrid");
  grid.innerHTML = "";
  captured.forEach((image) => {
    const img = document.createElement("img");
    img.src = image.data;
    img.alt = image.name;
    grid.appendChild(img);
  });
}

function setCameraRunning(running) {
  $("startCameraButton").disabled = running;
  $("captureFrameButton").disabled = !running;
  $("stopCameraButton").disabled = !running;
  $("livePlaceholder").hidden = running;
  $("liveStage").classList.toggle("running", running);
}

async function startCamera() {
  if (!navigator.mediaDevices?.getUserMedia) {
    $("cameraStatus").textContent = window.isSecureContext
      ? "Live camera is not supported by this browser. Use the standard photo option below."
      : "Live camera requires HTTPS on a phone. Use the standard photo option below, or open this page from a secure URL.";
    return;
  }
  $("startCameraButton").disabled = true;
  $("cameraStatus").textContent = "Starting rear camera...";
  try {
    mediaStream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: { ideal: "environment" },
        width: { ideal: 1920 },
        height: { ideal: 1080 },
      },
    });
    $("liveVideo").srcObject = mediaStream;
    await $("liveVideo").play();
    setCameraRunning(true);
    $("cameraStatus").textContent = "Camera ready. Hold the product steady and capture each useful view.";
  } catch (error) {
    stopCamera();
    const permissionMessage = error.name === "NotAllowedError"
      ? "Camera permission was denied or this page is not using HTTPS. Allow camera access, or use the standard photo option."
      : `Could not start the camera: ${error.message}`;
    $("cameraStatus").textContent = permissionMessage;
  }
}

function stopCamera() {
  if (mediaStream) {
    mediaStream.getTracks().forEach((track) => track.stop());
  }
  mediaStream = null;
  $("liveVideo").srcObject = null;
  setCameraRunning(false);
}

function captureFrame() {
  const video = $("liveVideo");
  if (!mediaStream || video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
    $("cameraStatus").textContent = "The camera is not ready yet.";
    return;
  }
  const maxSide = 1920;
  const scale = Math.min(1, maxSide / Math.max(video.videoWidth, video.videoHeight));
  const canvas = $("captureCanvas");
  canvas.width = Math.round(video.videoWidth * scale);
  canvas.height = Math.round(video.videoHeight * scale);
  const context = canvas.getContext("2d");
  context.drawImage(video, 0, 0, canvas.width, canvas.height);
  captured.push({
    name: `live-${Date.now()}.jpg`,
    mime: "image/jpeg",
    data: canvas.toDataURL("image/jpeg", 0.9),
  });
  render();
  $("cameraStatus").textContent = `Frame captured. ${captured.length} product image${captured.length === 1 ? "" : "s"} ready.`;
  if (navigator.vibrate) navigator.vibrate(40);
}

async function sendProduct() {
  if (!captured.length) return;
  $("sendButton").disabled = true;
  $("statusText").textContent = "Sending product...";
  const product = {
    id: `PHONE-${new Date().toISOString().replaceAll(":", "").slice(0, 19)}`,
    originalCount: captured.length,
    allImages: captured,
    images: captured,
  };

  try {
    const response = await fetch("/api/phone-product", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ product }),
    });
    const payload = await response.json();
    if (!payload.ok) throw new Error(payload.error || "Upload failed");
    $("statusText").textContent = "Product sent. Capture the next product.";
    captured = [];
    render();
  } catch (error) {
    $("statusText").textContent = `Send failed: ${error.message}`;
    $("sendButton").disabled = false;
  }
}

$("cameraInput").addEventListener("change", (event) => addFiles(event.target.files));
$("galleryInput").addEventListener("change", (event) => addFiles(event.target.files));
$("startCameraButton").addEventListener("click", startCamera);
$("captureFrameButton").addEventListener("click", captureFrame);
$("stopCameraButton").addEventListener("click", stopCamera);
$("clearButton").addEventListener("click", () => {
  captured = [];
  $("statusText").textContent = "";
  render();
});
$("sendButton").addEventListener("click", sendProduct);
window.addEventListener("pagehide", stopCamera);

setCameraRunning(false);
if (!navigator.mediaDevices?.getUserMedia) {
  $("cameraStatus").textContent = window.isSecureContext
    ? "This browser does not support live camera access. Use the standard photo option below."
    : "Live camera needs HTTPS on a phone. Standard photo capture remains available below.";
}
render();
