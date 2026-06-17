let captured = [];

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
$("clearButton").addEventListener("click", () => {
  captured = [];
  $("statusText").textContent = "";
  render();
});
$("sendButton").addEventListener("click", sendProduct);

render();
