const schemaKeys = [
  "ITEM_NAME",
  "BARCODE",
  "MANUFACTURER",
  "BRAND",
  "WEIGHT",
  "PACKAGING_TYPE",
  "COUNTRY",
  "VARIANT",
  "TYPE",
  "FRAGRANCE_FLAVOR",
  "PROMOTION",
  "ADDONS",
  "TAGLINE",
];

const modeCopy = {
  api: "API Vision sends selected product images to Gemini.",
  local: "Local Pipeline runs PaddleOCR and barcode detection, then asks Ollama to parse OCR text.",
};

let state = {
  mode: "api",
  products: [],
  results: [],
  selectedIndex: null,
  running: false,
  tableMode: "run",
  phoneIds: new Set(),
  localReady: false,
};

const $ = (id) => document.getElementById(id);

function settings() {
  return {
    mode: state.mode,
    ollamaHost: $("ollamaHost").value.trim(),
    localModel: $("localModel").value.trim(),
    localResize: $("localResize").checked,
    localResizeMaxSide: Number($("localResizeMaxSide").value || 1900),
    imageLimit: Number($("imageLimit").value || 2),
    selectionMode: $("selectionMode").value,
    numPredict: Number($("numPredict").value || 180),
  };
}

function nextSequentialName(filename) {
  const dot = filename.lastIndexOf(".");
  if (dot < 0) return "";
  const stem = filename.slice(0, dot);
  const ext = filename.slice(dot);
  const suffix = stem.slice(-9);
  const prefix = stem.slice(0, -9);
  const num = Number(suffix);
  if (!Number.isFinite(num)) return "";
  return `${prefix}${num + 1}${ext}`;
}

function groupFiles(files) {
  const sorted = [...files].sort((a, b) => a.name.localeCompare(b.name));
  const groups = [];
  let expected = sorted[0] ? sorted[0].name : "";

  for (const file of sorted) {
    if (!groups.length || file.name !== expected) {
      groups.push([]);
    }
    groups[groups.length - 1].push(file);
    expected = nextSequentialName(file.name);
  }

  return groups;
}

function selectImages(group, limit, mode = "spread") {
  if (mode === "all") return group;
  if (group.length <= limit) return group;
  if (mode === "first") return group.slice(0, limit);
  if (limit <= 1) return [group[0]];
  const selected = [];
  const seen = new Set();
  for (let i = 0; i < limit; i += 1) {
    const idx = Math.round((i * (group.length - 1)) / (limit - 1));
    if (!seen.has(idx)) {
      selected.push(group[idx]);
      seen.add(idx);
    }
  }
  return selected;
}

function fileToData(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({
      name: file.name,
      mime: file.type || "image/jpeg",
      data: reader.result,
    });
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

async function loadFiles(files) {
  const grouped = groupFiles(files);
  const products = [];
  $("searchInput").value = "";
  $("exportMessage").hidden = true;

  for (let i = 0; i < grouped.length; i += 1) {
    const allImages = await Promise.all(grouped[i].map(fileToData));
    products.push({
      id: `P${String(i + 1).padStart(3, "0")}`,
      originalCount: grouped[i].length,
      allImages,
      images: selectedImagesFromAll(allImages),
    });
  }

  state.products = products;
  state.tableMode = "run";
  state.results = products.map((product) => ({
    product_id: product.id,
    source: "pending",
    confidence: 0,
    latency_s: "",
    record: emptyRecord(),
    image_names: product.images.map((img) => img.name),
    raw: "",
    ok: false,
  }));
  state.selectedIndex = products.length ? 0 : null;
  render();
}

function appendProducts(products) {
  if (!products.length) return;
  if (state.tableMode === "saved") {
    state.products = [];
    state.results = [];
    state.selectedIndex = null;
    state.tableMode = "run";
    $("searchInput").value = "";
    $("exportMessage").hidden = false;
    $("exportMessage").textContent = "New phone product received. Switched from saved IMDB search to the extraction queue.";
  }
  const start = state.products.length;
  products.forEach((product, offset) => {
    const images = product.allImages || product.images || [];
    const normalized = {
      id: product.id || `P${String(start + offset + 1).padStart(3, "0")}`,
      originalCount: product.originalCount || images.length,
      allImages: images,
      images: selectedImagesFromAll(images),
    };
    state.products.push(normalized);
    state.results.push({
      product_id: normalized.id,
      source: "pending",
      confidence: 0,
      latency_s: "",
      record: emptyRecord(),
      image_names: normalized.images.map((img) => img.name),
      raw: "",
      ok: false,
    });
  });
  state.tableMode = "run";
  if (state.selectedIndex === null) state.selectedIndex = 0;
  render();
}

function selectedImagesFromAll(images) {
  const limit = Number($("imageLimit").value || 2);
  const mode = $("selectionMode").value;
  return selectImages(images, limit, mode);
}

function emptyRecord() {
  return Object.fromEntries(schemaKeys.map((key) => [key, ""]));
}

function badgeClass(confidence, ok = true) {
  if (!ok) return "bad";
  if (confidence >= 0.8) return "good";
  if (confidence >= 0.5) return "warn";
  return "bad";
}

function render() {
  if (state.tableMode === "saved") {
    $("summaryText").textContent = `${state.results.length} saved IMDB record(s) displayed.`;
  } else {
    $("summaryText").textContent = state.products.length
      ? `${state.products.length} products loaded. Click Run to extract, then select a row to review/edit.`
      : "Step 1: add product images.";
  }
  $("productCount").textContent = state.products.length;
  $("imageCount").textContent = state.products.reduce((sum, p) => sum + p.originalCount, 0);
  $("doneCount").textContent = state.results.filter((r) => r.ok).length;
  const avg = state.results.length
    ? state.results.reduce((sum, r) => sum + Number(r.confidence || 0), 0) / state.results.length
    : 0;
  $("avgConfidence").textContent = `${Math.round(avg * 100)}%`;
  $("startButton").disabled = !state.products.length || state.running;
  $("startButton").textContent = state.running
    ? "Running..."
    : state.mode === "api"
      ? "Run API Vision"
      : "Run Local Pipeline";
  $("exportButton").disabled = !state.results.some((r) => r.ok);
  $("saveDbButton").disabled = !state.results.some((r) => r.ok);

  renderRows();
  renderDetail();
}

function renderRows() {
  const body = $("resultsBody");
  body.innerHTML = "";
  state.results.forEach((result, index) => {
    const record = result.record || emptyRecord();
    const tr = document.createElement("tr");
    tr.className = state.selectedIndex === index ? "selected" : "";
    tr.addEventListener("click", () => {
      state.selectedIndex = index;
      render();
    });
    tr.innerHTML = `
      <td>${result.product_id}</td>
      <td><span class="badge">${result.source || "pending"}</span></td>
      <td><span class="badge ${badgeClass(Number(result.confidence || 0), result.ok)}">${Math.round(Number(result.confidence || 0) * 100)}%</span></td>
      <td>${escapeHtml(record.ITEM_NAME || "")}</td>
      <td>${escapeHtml(record.BRAND || "")}</td>
      <td>${escapeHtml(record.WEIGHT || "")}</td>
      <td>${statusText(result)}</td>
      <td class="reason-cell">${escapeHtml(shortReason(result))}</td>
    `;
    body.appendChild(tr);
  });
}

function renderDetail() {
  const index = state.selectedIndex;
  const hasDetail = index !== null && state.results[index];
  $("emptyDetail").hidden = hasDetail;
  $("detailContent").hidden = !hasDetail;
  if (!hasDetail) return;

  const result = state.results[index];
  const product = state.products[index] || { images: [], originalCount: 0 };
  if (product.images.length || product.allImages) {
    product.images = selectedImagesFromAll(product.allImages || product.images);
  }
  $("detailTitle").textContent = result.product_id;
  $("detailMeta").textContent = `${product.images.length || 0} selected of ${product.originalCount || 0} images | ${result.source || "pending"} | ${result.latency_s || 0}s`;

  const thumbs = $("thumbRow");
  thumbs.innerHTML = "";
  product.images.forEach((image) => {
    const img = document.createElement("img");
    img.src = image.data;
    img.alt = image.name;
    img.title = image.name;
    thumbs.appendChild(img);
  });

  renderDuplicates(result);

  const fields = $("fieldList");
  fields.innerHTML = "";
  schemaKeys.forEach((key) => {
    const row = document.createElement("label");
    row.className = "field-row";
    row.innerHTML = `<span>${key}</span>`;
    const input = document.createElement("input");
    input.value = result.record?.[key] || "";
    input.addEventListener("input", () => {
      state.results[index].record[key] = input.value;
    });
    row.appendChild(input);
    fields.appendChild(row);
  });

  $("rawOutput").textContent = detailText(result);
}

function renderDuplicates(result) {
  const box = $("duplicateBox");
  const hints = result.duplicate_hints || [];
  if (!hints.length) {
    box.hidden = true;
    box.innerHTML = "";
    return;
  }
  box.hidden = false;
  box.innerHTML = `<strong>Possible duplicate</strong><br>${hints
    .slice(0, 3)
    .map((hint) => `${escapeHtml(hint.reason)}: ${escapeHtml(hint.ITEM_NAME || "")}`)
    .join("<br>")}`;
}

function shortReason(result) {
  if (result.error) return result.error.slice(0, 120);
  if (result.ok === false && result.raw) return "Model returned invalid JSON";
  return "";
}

function statusText(result) {
  if (result.source === "running") return "running";
  if (result.ok) return "complete";
  if (result.error) return "failed";
  return "pending";
}

function detailText(result) {
  const parts = [];
  if (result.error) parts.push(`ERROR:\n${result.error}`);
  if (result.decoded_barcode) parts.push(`DECODED BARCODE:\n${result.decoded_barcode}`);
  if (result.ocr_text) parts.push(`OCR TEXT:\n${result.ocr_text}`);
  if (result.raw) parts.push(`RAW MODEL OUTPUT:\n${result.raw}`);
  if (!parts.length && result.ok === false) parts.push("No result yet, or the run failed before producing output.");
  return parts.join("\n\n");
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

async function runExtraction(onlyIndex = null, forcedMode = null) {
  const runSettings = settings();
  if (forcedMode) runSettings.mode = forcedMode;
  if (runSettings.mode === "api" && !$("apiKeyBand").classList.contains("configured")) {
    $("exportMessage").hidden = false;
    $("exportMessage").textContent = "Configure the Gemini API key before running API Vision.";
    return;
  }
  if (runSettings.mode === "local" && !state.localReady) {
    $("exportMessage").hidden = false;
    $("exportMessage").textContent = "Local Pipeline is locked. Install missing local dependencies first.";
    document.getElementById("localSettings").open = true;
    return;
  }
  state.running = true;
  render();

  const indexes = onlyIndex === null ? state.products.map((_, i) => i) : [onlyIndex];

  for (const index of indexes) {
    const productForRun = {
      ...state.products[index],
      images: selectedImagesFromAll(state.products[index].allImages || state.products[index].images),
    };
    state.products[index].images = productForRun.images;
    state.results[index] = {
      ...state.results[index],
      source: "running",
      ok: false,
      error: "",
    };
    render();

    const response = await fetch("/api/extract", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        settings: runSettings,
        products: [productForRun],
      }),
    });
    const payload = await response.json();
    state.results[index] = payload.results[0];
    render();
  }

  state.running = false;
  render();
}

async function exportCsv() {
  $("exportMessage").hidden = true;
  const response = await fetch("/api/export-csv", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ results: state.results, exportDir: $("exportDir").value.trim() }),
  });
  const payload = await response.json();
  if (!payload.ok) {
    $("exportMessage").hidden = false;
    $("exportMessage").textContent = payload.error || "CSV export failed.";
    return;
  }

  const link = document.createElement("a");
  link.href = payload.url || "#";
  link.download = payload.filename;
  if (payload.url) {
    document.body.appendChild(link);
    link.click();
    link.remove();
  }

  $("exportMessage").hidden = false;
  $("exportMessage").innerHTML = payload.url
    ? `CSV ready: <a href="${payload.url}" download="${payload.filename}">${payload.filename}</a>`
    : `CSV saved to: ${escapeHtml(payload.path)}`;
}

async function saveToDb() {
  const response = await fetch("/api/save-records", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ results: state.results.filter((r) => r.ok) }),
  });
  const payload = await response.json();
  $("exportMessage").hidden = false;
  $("exportMessage").textContent = `Saved to IMDB: ${payload.inserted || 0} new, ${payload.updated || 0} duplicate update(s).`;
}

async function searchDb() {
  const q = encodeURIComponent($("searchInput").value.trim());
  const response = await fetch(`/api/records?q=${q}`);
  const payload = await response.json();
  state.tableMode = "saved";
  state.products = [];
  state.results = (payload.records || []).map((record) => ({
    product_id: `DB-${record.id}`,
    source: "saved-imdb",
    model: record.model || "",
    confidence: Number(record.confidence || 0),
    latency_s: record.latency_s || "",
    ok: true,
    record: Object.fromEntries(schemaKeys.map((key) => [key, record[key] || ""])),
    image_names: String(record.image_names || "").split("|").filter(Boolean),
    raw: "",
  }));
  state.selectedIndex = state.results.length ? 0 : null;
  render();
}

async function viewAllDb() {
  $("searchInput").value = "";
  await searchDb();
}

async function clearDb() {
  const confirmed = window.confirm("Delete all saved IMDB records? This will not delete exported CSV files.");
  if (!confirmed) return;

  const response = await fetch("/api/clear-records", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  const payload = await response.json();
  $("exportMessage").hidden = false;
  $("exportMessage").textContent = `Deleted ${payload.deleted || 0} saved IMDB record(s).`;

  if (state.tableMode === "saved") {
    state.results = [];
    state.selectedIndex = null;
    render();
  }
}

async function pullPhoneQueue() {
  try {
    const response = await fetch("/api/phone-inbox");
    const payload = await response.json();
    const incoming = [];
    for (const product of payload.products || []) {
      if (!state.phoneIds.has(product.id)) {
        state.phoneIds.add(product.id);
        incoming.push(product);
      }
    }
    appendProducts(incoming);
  } catch {
    // Keep polling quiet; desktop workflow should not break if phone is absent.
  }
}

async function loadPhoneUrl() {
  try {
    const response = await fetch("/api/phone-url");
    const payload = await response.json();
    if (!payload.url) return;
    $("phoneUrlText").textContent = payload.url;
    $("phoneLink").href = payload.url;
    $("phoneQr").src = `/api/phone-qr?t=${Date.now()}`;
  } catch {
    $("phoneUrlText").textContent = "Phone URL unavailable";
  }
}

async function loadConfig() {
  try {
    const response = await fetch("/api/config");
    const payload = await response.json();
    renderApiConfig(payload);
  } catch {
    $("apiKeyStatus").textContent = "Could not load API configuration.";
  }
}

function renderApiConfig(config) {
  const band = $("apiKeyBand");
  if (config.geminiConfigured) {
    band.classList.add("configured");
    $("apiKeyStatus").textContent = `Configured: ${config.geminiKeyMasked} | Model: ${config.geminiModel}`;
    $("geminiApiKey").value = "";
    $("geminiApiKey").placeholder = "Replace saved key";
  } else {
    band.classList.remove("configured");
    $("apiKeyStatus").textContent = `Not configured. Paste the key once. Model: ${config.geminiModel || "gemini-2.5-flash-lite"}`;
  }
}

async function saveApiKey() {
  const key = $("geminiApiKey").value.trim();
  if (!key) {
    $("apiKeyStatus").textContent = "Paste a Gemini API key first.";
    return;
  }
  const response = await fetch("/api/config", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ geminiApiKey: key }),
  });
  const payload = await response.json();
  if (!payload.ok) {
    $("apiKeyStatus").textContent = payload.error || "Could not save key.";
    return;
  }
  renderApiConfig(payload);
}

async function loadLocalStatus() {
  try {
    const response = await fetch("/api/local-status");
    const payload = await response.json();
    renderLocalStatus(payload);
  } catch {
    renderLocalStatus({ ready: false, checks: {}, logTail: "Could not check local status." });
  }
}

function renderLocalStatus(status) {
  state.localReady = Boolean(status.ready);
  const panel = $("localReadiness");
  panel.classList.toggle("ready", state.localReady);
  $("localReadyTitle").textContent = status.running
    ? "Installing Local Pipeline..."
    : state.localReady
      ? "Local Pipeline Ready"
      : "Local Pipeline Locked";
  $("localReadyBadge").textContent = status.running ? "Installing" : state.localReady ? "Ready" : "Missing";
  $("localReadyBadge").className = `badge ${state.localReady ? "good" : "warn"}`;

  const labels = {
    paddleocr: "PaddleOCR",
    paddle: "PaddlePaddle",
    pyzbar: "Barcode reader",
    pillow: "Pillow",
    ollama: "Ollama server",
    model: "mymodel",
  };
  $("localCheckList").innerHTML = Object.entries(labels)
    .map(([key, label]) => {
      const item = status.checks?.[key] || { ok: false, message: "not checked" };
      return `<li>${item.ok ? "OK" : "Missing"} - ${label}: ${escapeHtml(item.message || "")}</li>`;
    })
    .join("");

  $("installLocalButton").disabled = Boolean(status.running);
  $("localSetupLog").hidden = !status.logTail;
  $("localSetupLog").textContent = status.logTail || "";
}

async function installLocalPipeline() {
  $("localSettings").open = true;
  const response = await fetch("/api/setup-local", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  const payload = await response.json();
  $("exportMessage").hidden = false;
  $("exportMessage").textContent = payload.message || "Local setup started.";
  await loadLocalStatus();
}

function setupEvents() {
  document.querySelectorAll(".method-card").forEach((button) => {
    button.addEventListener("click", () => {
      state.mode = button.dataset.mode;
      document.querySelectorAll(".method-card").forEach((btn) => btn.classList.remove("active"));
      button.classList.add("active");
      $("modeCopy").textContent = modeCopy[state.mode];
      render();
    });
  });

  $("chooseButton").addEventListener("click", () => $("fileInput").click());
  $("fileInput").addEventListener("change", (event) => loadFiles(event.target.files));
  $("saveApiKeyButton").addEventListener("click", saveApiKey);
  $("installLocalButton").addEventListener("click", installLocalPipeline);
  $("refreshLocalButton").addEventListener("click", loadLocalStatus);
  $("pullPhoneButton").addEventListener("click", pullPhoneQueue);
  $("startButton").addEventListener("click", () => runExtraction());
  $("exportButton").addEventListener("click", exportCsv);
  $("saveDbButton").addEventListener("click", saveToDb);
  $("clearDbButton").addEventListener("click", clearDb);
  $("searchButton").addEventListener("click", searchDb);
  $("viewAllButton").addEventListener("click", viewAllDb);
  $("searchInput").addEventListener("keydown", (event) => {
    if (event.key === "Enter") searchDb();
  });
  $("retryApiButton").addEventListener("click", () => {
    if (state.selectedIndex !== null) runExtraction(state.selectedIndex, "api");
  });
  $("imageLimit").addEventListener("change", () => {
    state.products.forEach((product) => {
      product.images = selectedImagesFromAll(product.allImages || product.images);
    });
    render();
  });
  $("selectionMode").addEventListener("change", () => {
    state.products.forEach((product) => {
      product.images = selectedImagesFromAll(product.allImages || product.images);
    });
    render();
  });

  const dropZone = $("dropZone");
  dropZone.addEventListener("dragover", (event) => {
    event.preventDefault();
    dropZone.classList.add("dragover");
  });
  dropZone.addEventListener("dragleave", () => dropZone.classList.remove("dragover"));
  dropZone.addEventListener("drop", (event) => {
    event.preventDefault();
    dropZone.classList.remove("dragover");
    loadFiles(event.dataTransfer.files);
  });
}

setupEvents();
loadConfig();
loadLocalStatus();
loadPhoneUrl();
setInterval(pullPhoneQueue, 4000);
setInterval(loadLocalStatus, 8000);
render();
