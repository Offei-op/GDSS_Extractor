let captured = [];
let mediaStream = null;
const PHONE_IMAGE_MAX_SIDE = 1280;
const PHONE_IMAGE_QUALITY = 0.72;

const $ = (id) => document.getElementById(id);

function bytesFromDataUrl(dataUrl) {
  const commaIndex = dataUrl.indexOf(",");
  if (commaIndex === -1) return 0;
  const base64Length = dataUrl.length - commaIndex - 1;
  return Math.round((base64Length * 3) / 4);
}

function formatBytes(bytes) {
  if (!bytes) return "0 KB";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function setUploadProgress(percent, label = "Uploading images...") {
  const safePercent = Math.max(0, Math.min(100, Math.round(percent)));
  $("uploadProgressCard").hidden = false;
  $("uploadProgressBar").value = safePercent;
  $("uploadProgressPercent").textContent = `${safePercent}%`;
  $("uploadProgressLabel").textContent = label;
}

function hideUploadProgress() {
  $("uploadProgressCard").hidden = true;
  $("uploadProgressBar").value = 0;
  $("uploadProgressPercent").textContent = "0%";
}

function dataUrlToImage(dataUrl) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("Could not read image."));
    image.src = dataUrl;
  });
}

async function resizeDataUrl(dataUrl, name, maxSide = PHONE_IMAGE_MAX_SIDE, quality = PHONE_IMAGE_QUALITY) {
  const image = await dataUrlToImage(dataUrl);
  const width = image.naturalWidth || image.width;
  const height = image.naturalHeight || image.height;
  const scale = Math.min(1, maxSide / Math.max(width, height));
  const canvas = $("captureCanvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext("2d", { alpha: false });
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const resized = canvas.toDataURL("image/jpeg", quality);
  return {
    name: (name || `phone-${Date.now()}.jpg`).replace(/\.[^.]+$/, ".jpg"),
    mime: "image/jpeg",
    data: resized,
    width: canvas.width,
    height: canvas.height,
    bytes: bytesFromDataUrl(resized),
  };
}

function fileToData(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const resized = await resizeDataUrl(reader.result, file.name || `phone-${Date.now()}.jpg`);
        resized.originalBytes = file.size || 0;
        resolve(resized);
      } catch (error) {
        reject(error);
      }
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

async function addFiles(files) {
  if (!files?.length) return;
  $("statusText").textContent = "Resizing images on phone before upload...";
  try {
    const images = await Promise.all([...files].map(fileToData));
    captured.push(...images);
    render();
    const saved = images.reduce((sum, image) => sum + Math.max(0, (image.originalBytes || image.bytes || 0) - (image.bytes || 0)), 0);
    $("statusText").textContent = saved
      ? `Added ${images.length} image${images.length === 1 ? "" : "s"} after resizing. Saved about ${formatBytes(saved)}.`
      : `Added ${images.length} resized image${images.length === 1 ? "" : "s"}.`;
  } catch (error) {
    $("statusText").textContent = `Could not resize image: ${error.message}`;
  }
}

function render() {
  const totalBytes = captured.reduce((sum, image) => sum + (image.bytes || bytesFromDataUrl(image.data)), 0);
  $("imageCount").textContent = `${captured.length} image${captured.length === 1 ? "" : "s"} · ${formatBytes(totalBytes)}`;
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
  const scale = Math.min(1, PHONE_IMAGE_MAX_SIDE / Math.max(video.videoWidth, video.videoHeight));
  const canvas = $("captureCanvas");
  canvas.width = Math.round(video.videoWidth * scale);
  canvas.height = Math.round(video.videoHeight * scale);
  const context = canvas.getContext("2d");
  context.drawImage(video, 0, 0, canvas.width, canvas.height);
  const data = canvas.toDataURL("image/jpeg", PHONE_IMAGE_QUALITY);
  captured.push({
    name: `live-${Date.now()}.jpg`,
    mime: "image/jpeg",
    data,
    width: canvas.width,
    height: canvas.height,
    bytes: bytesFromDataUrl(data),
  });
  render();
  $("cameraStatus").textContent = `Frame captured and resized. ${captured.length} product image${captured.length === 1 ? "" : "s"} ready.`;
  if (navigator.vibrate) navigator.vibrate(40);
}

function postJsonWithProgress(url, body, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);
    xhr.setRequestHeader("Content-Type", "application/json");
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        onProgress((event.loaded / event.total) * 100);
      }
    };
    xhr.onload = () => {
      try {
        const payload = JSON.parse(xhr.responseText || "{}");
        if (xhr.status < 200 || xhr.status >= 300) {
          reject(new Error(payload.error || `Upload failed with HTTP ${xhr.status}`));
          return;
        }
        resolve(payload);
      } catch {
        reject(new Error("Upload response was not valid JSON."));
      }
    };
    xhr.onerror = () => reject(new Error("Network error while sending product."));
    xhr.ontimeout = () => reject(new Error("Upload timed out."));
    xhr.timeout = 180000;
    xhr.send(body);
  });
}

async function sendProduct() {
  if (!captured.length) return;
  $("sendButton").disabled = true;
  setUploadProgress(3, "Preparing upload...");
  $("statusText").textContent = "Preparing resized images...";
  const product = {
    id: `PHONE-${new Date().toISOString().replaceAll(":", "").slice(0, 19)}`,
    originalCount: captured.length,
    allImages: captured,
    images: captured,
  };

  try {
    const body = JSON.stringify({ product });
    $("statusText").textContent = `Sending ${captured.length} image${captured.length === 1 ? "" : "s"} (${formatBytes(body.length)})...`;
    const payload = await postJsonWithProgress("/api/phone-product", body, (percent) => {
      setUploadProgress(percent, "Sending images...");
    });
    if (!payload.ok) throw new Error(payload.error || "Upload failed");
    setUploadProgress(100, "Upload complete");
    $("statusText").textContent = "Product sent. Capture the next product.";
    captured = [];
    render();
    setTimeout(hideUploadProgress, 1200);
  } catch (error) {
    setUploadProgress(0, "Upload failed");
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
  hideUploadProgress();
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
