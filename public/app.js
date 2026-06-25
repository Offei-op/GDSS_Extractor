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

const geminiPricing = {
  model: "gemini-2.5-flash-lite",
  inputPer1M: 0.10,
  outputPer1M: 0.40,
  source: "https://ai.google.dev/gemini-api/docs/pricing",
};

const roughCostAssumptions = {
  inputTokensPerImage: 1300,
  outputTokensPerProduct: 256,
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
  barcodeFix: null,
  localStatus: null,
};

let extractionStatusTimer = null;
let localSetupStatusTimer = null;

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
    apiRetries: Math.max(0, Math.min(5, Number($("apiRetries").value || 0))),
  };
}

function nextSequentialName(filename) {
  const dot = filename.lastIndexOf(".");
  if (dot < 0) return "";
  const stem = filename.slice(0, dot);
  const ext = filename.slice(dot);
  const match = stem.match(/^(.*?)(\d+)$/);
  if (!match) return "";
  const [, prefix, suffix] = match;
  const next = String(Number(suffix) + 1).padStart(suffix.length, "0");
  return `${prefix}${next}${ext}`;
}

function groupFiles(files, mode = "sequential") {
  const sorted = [...files].sort((a, b) => a.name.localeCompare(b.name));
  if (mode === "one") return sorted.map((file) => [file]);
  if (mode === "all") return sorted.length ? [sorted] : [];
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
  const grouped = groupFiles(files, $("groupingMode").value);
  const products = [];
  $("groupingPanel").open = false;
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

function pendingResult(product) {
  return {
    product_id: product.id,
    source: "pending",
    confidence: 0,
    latency_s: "",
    record: emptyRecord(),
    image_names: product.images.map((img) => img.name),
    raw: "",
    ok: false,
  };
}

function resetAfterGrouping(message = "Product grouping changed. Run extraction when the groups look correct.") {
  state.products = state.products
    .filter((product) => (product.allImages || product.images || []).length)
    .map((product, index) => {
      const allImages = product.allImages || product.images || [];
      const normalized = {
        ...product,
        id: `P${String(index + 1).padStart(3, "0")}`,
        originalCount: allImages.length,
        allImages,
      };
      normalized.images = selectedImagesFromAll(allImages);
      return normalized;
    });
  state.results = state.products.map(pendingResult);
  state.selectedIndex = state.products.length ? 0 : null;
  state.tableMode = "run";
  $("exportMessage").hidden = false;
  $("exportMessage").textContent = message;
  render();
}

function splitProduct(productIndex, imageIndex) {
  const product = state.products[productIndex];
  const images = product?.allImages || [];
  if (!product || imageIndex <= 0 || imageIndex >= images.length) return;
  state.products.splice(
    productIndex,
    1,
    { ...product, allImages: images.slice(0, imageIndex) },
    { ...product, allImages: images.slice(imageIndex) },
  );
  resetAfterGrouping(`Split ${product.id} into two product groups.`);
}

function mergeWithPrevious(productIndex) {
  if (productIndex <= 0 || productIndex >= state.products.length) return;
  const previous = state.products[productIndex - 1];
  const current = state.products[productIndex];
  previous.allImages = [...(previous.allImages || []), ...(current.allImages || [])];
  state.products.splice(productIndex, 1);
  resetAfterGrouping(`Merged ${current.id} into the previous product group.`);
}

function removeGroup(productIndex) {
  const product = state.products[productIndex];
  if (!product) return;
  state.products.splice(productIndex, 1);
  resetAfterGrouping(`Removed product group ${product.id}.`);
}

function removeGroupImage(productIndex, imageIndex) {
  const product = state.products[productIndex];
  if (!product) return;
  product.allImages.splice(imageIndex, 1);
  resetAfterGrouping(`Removed one image from ${product.id}.`);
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

function validateBarcode(value) {
  const barcode = String(value || "").replace(/\D/g, "");
  const names = {
    8: "GTIN-8",
    12: "UPC-A / GTIN-12",
    13: "EAN-13 / GTIN-13",
    14: "GTIN-14",
  };
  if (!barcode) {
    return { barcode, status: "missing", valid: false, symbology: "", message: "No barcode detected." };
  }
  const symbology = names[barcode.length] || "";
  if (!symbology) {
    return {
      barcode,
      status: "invalid_length",
      valid: false,
      symbology,
      message: "Barcode must contain 8, 12, 13, or 14 digits.",
    };
  }
  const payload = barcode.slice(0, -1).split("").reverse();
  const weightedSum = payload.reduce(
    (sum, digit, index) => sum + Number(digit) * (index % 2 === 0 ? 3 : 1),
    0,
  );
  const expected = String((10 - (weightedSum % 10)) % 10);
  if (barcode.at(-1) !== expected) {
    return {
      barcode,
      status: "invalid_checksum",
      valid: false,
      symbology,
      expected_check_digit: expected,
      message: `Invalid ${symbology} check digit; expected ${expected}.`,
    };
  }
  return {
    barcode,
    status: "valid",
    valid: true,
    symbology,
    expected_check_digit: expected,
    message: `Valid ${symbology} barcode.`,
  };
}

function formatUsd(value, precision = 6) {
  const amount = Number(value || 0);
  if (amount >= 0.01) return `$${amount.toFixed(4)}`;
  return `$${amount.toFixed(precision)}`;
}

function estimateApiRunCost(products = state.products) {
  const imageCount = products.reduce((sum, product) => {
    const selected = selectedImagesFromAll(product.allImages || product.images || []);
    return sum + selected.length;
  }, 0);
  const inputTokens = imageCount * roughCostAssumptions.inputTokensPerImage;
  const outputTokens = products.length * Number($("numPredict").value || roughCostAssumptions.outputTokensPerProduct);
  return (inputTokens * geminiPricing.inputPer1M + outputTokens * geminiPricing.outputPer1M) / 1_000_000;
}

function actualRunCost() {
  return state.results.reduce((sum, result) => sum + Number(result.cost_estimate?.usd || 0), 0);
}

function renderCosting() {
  const planned = state.mode === "api" && state.tableMode !== "saved"
    ? estimateApiRunCost()
    : 0;
  const actual = actualRunCost();
  $("estimatedCost").textContent = formatUsd(planned);
  $("actualCost").textContent = formatUsd(actual);

  if (state.mode === "local") {
    $("costSummary").textContent = "Local Pipeline has no external API token charge. It still uses local electricity/hardware and setup time.";
    return;
  }
  if (state.tableMode === "saved") {
    $("costSummary").textContent = "Saved records show historical data; new API cost is only estimated for queued products.";
    return;
  }
  const imageCount = state.products.reduce((sum, product) => {
    const selected = selectedImagesFromAll(product.allImages || product.images || []);
    return sum + selected.length;
  }, 0);
  $("costSummary").textContent = `Rough pre-run estimate for ${state.products.length} product(s), ${imageCount} selected image(s). Actual run cost uses Gemini usageMetadata when returned. Rates: $${geminiPricing.inputPer1M}/1M input, $${geminiPricing.outputPer1M}/1M output.`;
}

function stopExtractionStatusPolling() {
  if (extractionStatusTimer) {
    clearInterval(extractionStatusTimer);
    extractionStatusTimer = null;
  }
}

function startLocalSetupPolling() {
  if (localSetupStatusTimer) clearInterval(localSetupStatusTimer);
  localSetupStatusTimer = setInterval(async () => {
    await loadLocalStatus();
    if (!document.getElementById("localReadyTitle").textContent.includes("Installing")) {
      clearInterval(localSetupStatusTimer);
      localSetupStatusTimer = null;
    }
  }, 2500);
}

function startExtractionStatusPolling() {
  stopExtractionStatusPolling();
  extractionStatusTimer = setInterval(async () => {
    try {
      const response = await fetch("/api/extraction-status");
      const status = await response.json();
      if (!state.running) return;
      const product = status.product_id ? `${status.product_id}: ` : "";
      const stage = status.stage ? `[${status.stage}] ` : "";
      $("exportMessage").hidden = false;
      $("exportMessage").textContent = `${product}${stage}${status.detail || "Working..."}`;
    } catch {
      // Progress polling is helpful, not required for extraction to complete.
    }
  }, 1000);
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

  renderCosting();
  renderGrouping();
  renderRows();
  renderDetail();
}

function renderGrouping() {
  const panel = $("groupingPanel");
  const grid = $("groupingGrid");
  const visible = state.tableMode !== "saved" && state.products.length > 0;
  panel.hidden = !visible;
  grid.innerHTML = "";
  if (!visible) return;

  $("groupingBadge").textContent = `${state.products.length} product group${state.products.length === 1 ? "" : "s"}`;
  state.products.forEach((product, productIndex) => {
    const images = product.allImages || product.images || [];
    const card = document.createElement("article");
    card.className = "group-card";

    const header = document.createElement("div");
    header.className = "group-card-head";
    header.innerHTML = `<div><strong>${escapeHtml(product.id)}</strong><span>${images.length} image${images.length === 1 ? "" : "s"}</span></div>`;
    const actions = document.createElement("div");
    actions.className = "group-actions";
    if (productIndex > 0) {
      const merge = document.createElement("button");
      merge.textContent = "Merge previous";
      merge.disabled = state.running;
      merge.addEventListener("click", () => mergeWithPrevious(productIndex));
      actions.appendChild(merge);
    }
    const remove = document.createElement("button");
    remove.textContent = "Remove group";
    remove.className = "danger";
    remove.disabled = state.running;
    remove.addEventListener("click", () => removeGroup(productIndex));
    actions.appendChild(remove);
    header.appendChild(actions);
    card.appendChild(header);

    const imageGrid = document.createElement("div");
    imageGrid.className = "group-images";
    images.forEach((image, imageIndex) => {
      const item = document.createElement("div");
      item.className = "group-image";
      const img = document.createElement("img");
      img.src = image.data;
      img.alt = image.name;
      const name = document.createElement("span");
      name.textContent = image.name;
      const controls = document.createElement("div");
      if (imageIndex > 0) {
        const split = document.createElement("button");
        split.textContent = "Split here";
        split.disabled = state.running;
        split.addEventListener("click", () => splitProduct(productIndex, imageIndex));
        controls.appendChild(split);
      }
      const removeImage = document.createElement("button");
      removeImage.textContent = "Remove";
      removeImage.disabled = state.running;
      removeImage.addEventListener("click", () => removeGroupImage(productIndex, imageIndex));
      controls.appendChild(removeImage);
      item.append(img, name, controls);
      imageGrid.appendChild(item);
    });
    card.appendChild(imageGrid);
    grid.appendChild(card);
  });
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
      <td>${barcodeBadge(result)}</td>
      <td>${statusText(result)}</td>
      <td class="reason-cell">${escapeHtml(shortReason(result))}</td>
    `;
    const actionCell = document.createElement("td");
    actionCell.className = "row-action-cell";
    const actions = document.createElement("div");
    actions.className = "row-actions";
    if (result.error) {
      const retry = document.createElement("button");
      retry.className = "row-retry-button";
      retry.textContent = "Retry";
      retry.disabled = state.running;
      retry.addEventListener("click", (event) => {
        event.stopPropagation();
        state.selectedIndex = index;
        runExtraction(index, retryModeForResult(result));
      });
      actions.appendChild(retry);
    }
    actionCell.textContent = "";
    const remove = document.createElement("button");
    remove.className = "row-delete-button";
    remove.textContent = state.tableMode === "saved" ? "Delete" : "Remove";
    remove.disabled = state.running;
    remove.addEventListener("click", (event) => {
      event.stopPropagation();
      if (state.tableMode === "saved") {
        deleteSavedRecord(index);
      } else {
        removeQueueProduct(index);
      }
    });
    actions.appendChild(remove);
    actionCell.appendChild(actions);
    tr.appendChild(actionCell);
    body.appendChild(tr);
  });
}

function removeQueueProduct(index) {
  const product = state.products[index];
  if (!product || state.running) return;
  const confirmed = window.confirm(`Remove ${product.id} from the extraction queue?`);
  if (!confirmed) return;
  state.products.splice(index, 1);
  state.results.splice(index, 1);
  state.products = state.products.map((item, itemIndex) => ({
    ...item,
    id: `P${String(itemIndex + 1).padStart(3, "0")}`,
  }));
  state.results = state.results.map((result, itemIndex) => ({
    ...result,
    product_id: state.products[itemIndex]?.id || result.product_id,
  }));
  state.selectedIndex = state.results.length ? Math.min(index, state.results.length - 1) : null;
  $("exportMessage").hidden = false;
  $("exportMessage").textContent = `Removed ${product.id} from the queue.`;
  render();
}

async function deleteSavedRecord(index) {
  const result = state.results[index];
  const recordId = result?.db_id;
  if (!recordId) return;
  const label = result.record?.ITEM_NAME || result.record?.BARCODE || `record ${recordId}`;
  const confirmed = window.confirm(`Delete saved IMDB product "${label}"?`);
  if (!confirmed) return;
  const response = await fetch("/api/delete-record", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: recordId }),
  });
  const payload = await response.json();
  if (!response.ok || !payload.ok) {
    $("exportMessage").hidden = false;
    $("exportMessage").textContent = payload.error || "Could not delete saved IMDB record.";
    return;
  }
  state.results.splice(index, 1);
  state.selectedIndex = state.results.length ? Math.min(index, state.results.length - 1) : null;
  $("exportMessage").hidden = false;
  $("exportMessage").textContent = `Deleted saved IMDB record ${recordId}.`;
  render();
}

function retryModeForResult(result) {
  const source = String(result.source || "").toLowerCase();
  if (source === "local" || source === "local-pipeline" || source === "ollama") return "local";
  if (source === "api" || source === "gemini") return "api";
  return state.mode;
}

function barcodeBadge(result) {
  const current = validateBarcode(result.record?.BARCODE || "");
  const serverValidation = result.barcode_validation || {};
  const unchanged = serverValidation.barcode === undefined || serverValidation.barcode === current.barcode;
  const conflict = unchanged && Boolean(serverValidation.conflict);
  if (conflict) return '<span class="badge bad">Conflict</span>';
  if (current.valid) return `<span class="badge good">${escapeHtml(current.symbology)}</span>`;
  if (current.status === "missing") return '<span class="badge warn">Missing</span>';
  return '<span class="badge bad">Invalid</span>';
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
  const attempts = Number(result.api_attempts || 0);
  const attemptText = attempts > 1 ? ` | ${attempts} API attempts` : "";
  const costText = result.cost_estimate ? ` | cost ${formatUsd(result.cost_estimate.usd)}` : "";
  $("detailMeta").textContent = `${product.images.length || 0} selected of ${product.originalCount || 0} images | ${result.source || "pending"} | ${result.latency_s || 0}s${attemptText}${costText}`;
  $("retryApiButton").hidden = state.tableMode === "saved";
  $("retryApiButton").disabled = state.running || !state.products[index];
  $("retryApiButton").textContent = result.error ? "Retry Failed Product" : "Retry Product";
  $("saveRecordButton").hidden = state.tableMode !== "saved";
  $("saveRecordButton").disabled = state.running || !result.db_id;
  $("deleteDetailButton").disabled = state.running;
  $("deleteDetailButton").textContent = state.tableMode === "saved" ? "Delete Record" : "Remove Product";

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
  renderBarcodeValidation(result);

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
      if (key === "BARCODE") {
        state.results[index].barcode_validation = {
          ...validateBarcode(input.value),
          source: "manual",
          conflict: false,
        };
        renderBarcodeValidation(state.results[index]);
      }
    });
    row.appendChild(input);
    fields.appendChild(row);
  });

  $("rawOutput").textContent = detailText(result);
}

function renderBarcodeValidation(result) {
  const box = $("barcodeBox");
  const current = validateBarcode(result.record?.BARCODE || "");
  const serverValidation = result.barcode_validation || {};
  const wasEdited = serverValidation.barcode !== undefined && serverValidation.barcode !== current.barcode;
  const validation = wasEdited ? { ...current, source: "manual", conflict: false } : { ...current, ...serverValidation };
  const conflict = Boolean(validation.conflict);
  const tone = conflict || (validation.status !== "valid" && validation.status !== "missing")
    ? "bad"
    : validation.valid
      ? "good"
      : "warn";
  const label = conflict ? "Barcode conflict" : validation.valid ? "Barcode valid" : validation.status === "missing" ? "Barcode missing" : "Barcode invalid";
  const source = validation.source && validation.source !== "none" ? ` Source: ${validation.source}.` : "";
  box.hidden = false;
  box.className = `barcode-box ${tone}`;
  box.innerHTML = `<strong>${escapeHtml(label)}</strong><br><span>${escapeHtml(validation.message || current.message)}${escapeHtml(source)}</span>`;
  const productIndex = state.selectedIndex;
  const product = productIndex === null ? null : state.products[productIndex];
  const images = product?.allImages || product?.images || [];
  if (tone === "bad" && images.length) {
    const fixButton = document.createElement("button");
    fixButton.className = "barcode-fix-button";
    fixButton.textContent = "Fix Barcode";
    fixButton.addEventListener("click", () => openBarcodeFix(productIndex));
    box.appendChild(fixButton);
  }
}

function openBarcodeFix(productIndex) {
  const product = state.products[productIndex];
  if (!product) return;
  const images = product.allImages || product.images || [];
  if (!images.length) return;
  state.barcodeFix = { productIndex, imageIndex: 0 };
  $("barcodeCorrectionInput").value = state.results[productIndex]?.record?.BARCODE || "";
  $("barcodeFixModal").hidden = false;
  renderBarcodeFixModal();
  $("barcodeCorrectionInput").focus();
}

function closeBarcodeFix() {
  $("barcodeFixModal").hidden = true;
  state.barcodeFix = null;
}

function barcodeFixImages() {
  if (!state.barcodeFix) return [];
  const product = state.products[state.barcodeFix.productIndex];
  return product?.allImages || product?.images || [];
}

function renderBarcodeFixModal() {
  if (!state.barcodeFix) return;
  const images = barcodeFixImages();
  if (!images.length) {
    closeBarcodeFix();
    return;
  }
  state.barcodeFix.imageIndex = Math.max(0, Math.min(state.barcodeFix.imageIndex, images.length - 1));
  const image = images[state.barcodeFix.imageIndex];
  $("barcodeFixImage").src = image.data;
  $("barcodeFixImage").alt = image.name || "Product image";
  $("barcodeImageCounter").textContent = `Image ${state.barcodeFix.imageIndex + 1} of ${images.length}`;
  $("barcodeImageName").textContent = image.name || "";
  $("barcodeImagePrevious").disabled = state.barcodeFix.imageIndex === 0;
  $("barcodeImageNext").disabled = state.barcodeFix.imageIndex === images.length - 1;
  renderBarcodeFixFeedback();
}

function moveBarcodeFixImage(offset) {
  if (!state.barcodeFix) return;
  state.barcodeFix.imageIndex += offset;
  renderBarcodeFixModal();
}

function renderBarcodeFixFeedback() {
  const validation = validateBarcode($("barcodeCorrectionInput").value);
  const feedback = $("barcodeFixFeedback");
  feedback.className = `barcode-fix-feedback ${validation.valid ? "good" : validation.status === "missing" ? "warn" : "bad"}`;
  feedback.textContent = validation.message;
  return validation;
}

async function saveBarcodeCorrection() {
  if (!state.barcodeFix) return;
  const result = state.results[state.barcodeFix.productIndex];
  if (!result) return;
  const button = $("barcodeFixSave");
  button.disabled = true;
  button.textContent = "Validating...";
  let validation;
  try {
    const response = await fetch("/api/validate-barcode", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ barcode: $("barcodeCorrectionInput").value }),
    });
    const payload = await response.json();
    if (response.status === 404) {
      // The browser can load newer static files from a server process that was
      // started before this endpoint existed. Keep correction usable until restart.
      validation = validateBarcode($("barcodeCorrectionInput").value);
    } else {
      if (!response.ok || !payload.validation) throw new Error(payload.error || "Validation failed.");
      validation = payload.validation;
    }
  } catch (error) {
    const feedback = $("barcodeFixFeedback");
    feedback.className = "barcode-fix-feedback bad";
    feedback.textContent = error.message || "Could not validate the barcode.";
    button.disabled = false;
    button.textContent = "Save & Validate";
    return;
  }
  result.record.BARCODE = validation.barcode;
  result.barcode_validation = {
    ...validation,
    source: "manual",
    conflict: false,
    model_barcode: "",
    scanner_barcode: "",
  };
  render();
  if (validation.valid) {
    closeBarcodeFix();
  } else {
    $("barcodeCorrectionInput").focus();
  }
  button.disabled = false;
  button.textContent = "Save & Validate";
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
  const validation = result.barcode_validation || validateBarcode(result.record?.BARCODE || "");
  if (validation.conflict) return "Scanner and model returned different barcodes";
  if (validation.status !== "valid" && validation.status !== "missing") return validation.message || "Invalid barcode";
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
  if (result.cost_estimate) {
    const cost = result.cost_estimate;
    parts.push(`COST ESTIMATE:\n${formatUsd(cost.usd)} (${cost.input_tokens || 0} input tokens, ${cost.output_tokens || 0} output tokens)\n${cost.basis || ""}`);
  }
  if (result.ocr_model && Object.keys(result.ocr_model).length) {
    parts.push(`OCR MODEL:\n${JSON.stringify(result.ocr_model, null, 2)}`);
  }
  if (result.decoded_barcode) parts.push(`DECODED BARCODE:\n${result.decoded_barcode}`);
  if (result.api_attempts > 1) parts.push(`API ATTEMPTS:\n${result.api_attempts}`);
  if (result.usage_metadata && Object.keys(result.usage_metadata).length) {
    parts.push(`API USAGE METADATA:\n${JSON.stringify(result.usage_metadata, null, 2)}`);
  }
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
  $("groupingPanel").open = false;
  state.running = true;
  $("exportMessage").hidden = false;
  $("exportMessage").textContent = "Starting extraction...";
  startExtractionStatusPolling();
  render();

  const indexes = onlyIndex === null ? state.products.map((_, i) => i) : [onlyIndex];
  const concurrency = onlyIndex === null
    ? Math.max(1, Math.min(4, Number($("batchConcurrency").value || 2), indexes.length))
    : 1;
  let cursor = 0;

  async function runOne(index) {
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

    try {
      const response = await fetch("/api/extract", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          settings: runSettings,
          products: [productForRun],
        }),
      });
      const payload = await response.json();
      if (!response.ok || !payload.results?.[0]) {
        throw new Error(payload.error || `Extraction failed with HTTP ${response.status}.`);
      }
      state.results[index] = payload.results[0];
    } catch (error) {
      state.results[index] = {
        ...state.results[index],
        product_id: productForRun.id,
        source: runSettings.mode,
        ok: false,
        error: error.message || "Extraction request failed.",
      };
    }
    render();
  }

  async function worker() {
    while (cursor < indexes.length) {
      const index = indexes[cursor];
      cursor += 1;
      await runOne(index);
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  state.running = false;
  stopExtractionStatusPolling();
  $("exportMessage").hidden = false;
  $("exportMessage").textContent = "Extraction finished. Review results, fix any issues, then save or export.";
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
  const barcodeIssues = state.results.filter((result) => {
    if (!result.ok) return false;
    const current = validateBarcode(result.record?.BARCODE || "");
    const conflict = result.barcode_validation?.conflict
      && result.barcode_validation?.barcode === current.barcode;
    return conflict || (current.status !== "valid" && current.status !== "missing");
  });
  if (barcodeIssues.length) {
    const confirmed = window.confirm(
      `${barcodeIssues.length} result(s) have an invalid or conflicting barcode. Save them for manual review anyway?`,
    );
    if (!confirmed) return;
  }
  const response = await fetch("/api/save-records", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ results: state.results.filter((r) => r.ok) }),
  });
  const payload = await response.json();
  $("exportMessage").hidden = false;
  $("exportMessage").textContent = `Saved to IMDB: ${payload.inserted || 0} new, ${payload.updated || 0} duplicate update(s).`;
}

async function saveCurrentSavedRecord() {
  if (state.tableMode !== "saved" || state.selectedIndex === null) return;
  const result = state.results[state.selectedIndex];
  if (!result?.db_id) return;
  const response = await fetch("/api/update-record", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: result.db_id, record: result.record }),
  });
  const payload = await response.json();
  if (!response.ok || !payload.ok) {
    $("exportMessage").hidden = false;
    $("exportMessage").textContent = payload.error || "Could not save IMDB changes.";
    return;
  }
  const record = payload.record;
  state.results[state.selectedIndex] = {
    ...result,
    product_id: `DB-${record.id}`,
    db_id: record.id,
    record: Object.fromEntries(schemaKeys.map((key) => [key, record[key] || ""])),
    barcode_validation: { ...validateBarcode(record.BARCODE || ""), source: "saved-imdb", conflict: false },
  };
  $("exportMessage").hidden = false;
  $("exportMessage").textContent = `Saved changes to IMDB record ${record.id}.`;
  render();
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
    db_id: record.id,
    record: Object.fromEntries(schemaKeys.map((key) => [key, record[key] || ""])),
    image_names: String(record.image_names || "").split("|").filter(Boolean),
    raw: "",
    barcode_validation: { ...validateBarcode(record.BARCODE || ""), source: "saved-imdb", conflict: false },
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
    $("securePhoneButton").disabled = Boolean(payload.secure);
    $("securePhoneButton").textContent = payload.secure ? "HTTPS Camera Link Ready" : "Start HTTPS Camera Link";
    $("securePhoneStatus").textContent = payload.secure
      ? "Secure tunnel active. Scan the refreshed QR code."
      : payload.available
        ? "Cloudflared ready. Start the secure link before scanning."
        : "Run setup_secure_phone.bat once to enable HTTPS live camera access.";
  } catch {
    $("phoneUrlText").textContent = "Phone URL unavailable";
  }
}

async function startSecurePhoneLink() {
  const button = $("securePhoneButton");
  button.disabled = true;
  button.textContent = "Starting HTTPS...";
  $("securePhoneStatus").textContent = "Creating a temporary secure phone link...";
  try {
    const response = await fetch("/api/start-secure-phone", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    const payload = await response.json();
    if (!response.ok || !payload.ok) throw new Error(payload.error || "Could not start secure phone link.");
    await loadPhoneUrl();
    $("exportMessage").hidden = false;
    $("exportMessage").textContent = "HTTPS phone link ready. Scan the refreshed QR code for live camera capture.";
  } catch (error) {
    button.disabled = false;
    button.textContent = "Start HTTPS Camera Link";
    $("securePhoneStatus").textContent = error.message;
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
  const refreshButton = $("refreshLocalButton");
  const oldRefreshText = refreshButton?.textContent || "Refresh Status";
  if (refreshButton) {
    refreshButton.disabled = true;
    refreshButton.textContent = "Checking...";
  }
  try {
    const response = await fetch("/api/local-status");
    if (!response.ok) throw new Error(`Status check failed: HTTP ${response.status}`);
    const payload = await response.json();
    renderLocalStatus(payload);
  } catch (error) {
    renderLocalStatus({
      ready: false,
      checks: {},
      logTail: error?.message || "Could not check local status.",
    });
  } finally {
    if (refreshButton) {
      refreshButton.disabled = false;
      refreshButton.textContent = oldRefreshText;
    }
  }
}

function renderLocalStatus(status) {
  state.localStatus = status;
  const profileSelect = $("localPaddleProfile");
  if (status.runtime?.profile && !profileSelect.dataset.userTouched) {
    profileSelect.value = status.runtime.profile;
  }
  if (status.runtime?.python) $("externalPythonPath").value = status.runtime.python;
  if (!$("externalPythonPath").value) {
    $("externalPythonPath").value = "C:\\Users\\Papa Offei\\AppData\\Local\\Programs\\Python\\Python313\\python.exe";
  }
  const selectedProfile = profileSelect.value;
  const savedProfile = status.runtime?.profile || "cpu";
  const selectedExternalPython = $("externalPythonPath").value.trim();
  const savedExternalPython = status.runtime?.python || "";
  const selectedRuntimeIsSaved = selectedProfile === savedProfile
    && (selectedProfile !== "external" || selectedExternalPython === savedExternalPython);
  state.localReady = Boolean(status.ready) && selectedRuntimeIsSaved;
  const panel = $("localReadiness");
  panel.classList.toggle("ready", state.localReady);
  $("localReadyTitle").textContent = status.running
    ? "Installing Local Pipeline..."
    : state.localReady
      ? "Local Pipeline Ready"
      : status.ready && !selectedRuntimeIsSaved
        ? "Apply Selected Runtime"
      : "Local Pipeline Locked";
  $("localReadyBadge").textContent = status.running ? "Installing" : state.localReady ? "Ready" : status.ready && !selectedRuntimeIsSaved ? "Needs install" : "Missing";
  $("localReadyBadge").className = `badge ${state.localReady ? "good" : "warn"}`;
  const runtime = status.runtime || {};
  const runtimeText = runtime.profile === "external"
    ? `Runtime: external GPU Python (${runtime.python || "not configured"})`
    : runtime.profile === "gpu"
      ? "Runtime: app venv GPU"
      : "Runtime: app venv CPU";
  $("localRuntimeLabel").textContent = selectedRuntimeIsSaved
    ? runtimeText
    : `${runtimeText} | selected ${selectedProfile} is not active yet. Click Install Local Pipeline.`;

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
  $("localSetupLogPanel").hidden = !status.logTail;
  $("localSetupLog").textContent = status.logTail || "";
}

async function installLocalPipeline() {
  $("localSettings").open = true;
  const profile = $("localPaddleProfile").value;
  const externalPython = $("externalPythonPath").value.trim();
  if (profile === "external" && !externalPython) {
    $("exportMessage").hidden = false;
    $("exportMessage").textContent = "Paste the existing Python path that already runs PaddleOCR.";
    return;
  }
  const response = await fetch("/api/setup-local", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ profile, externalPython }),
  });
  const payload = await response.json();
  $("exportMessage").hidden = false;
  $("exportMessage").textContent = payload.message || "Local setup started.";
  await loadLocalStatus();
  startLocalSetupPolling();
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
  $("securePhoneButton").addEventListener("click", startSecurePhoneLink);
  $("startButton").addEventListener("click", () => runExtraction());
  $("exportButton").addEventListener("click", exportCsv);
  $("saveDbButton").addEventListener("click", saveToDb);
  $("clearDbButton").addEventListener("click", clearDb);
  $("searchButton").addEventListener("click", searchDb);
  $("viewAllButton").addEventListener("click", viewAllDb);
  $("saveRecordButton").addEventListener("click", saveCurrentSavedRecord);
  $("deleteDetailButton").addEventListener("click", () => {
    if (state.selectedIndex === null) return;
    if (state.tableMode === "saved") {
      deleteSavedRecord(state.selectedIndex);
    } else {
      removeQueueProduct(state.selectedIndex);
    }
  });
  $("barcodeFixClose").addEventListener("click", closeBarcodeFix);
  $("barcodeFixCancel").addEventListener("click", closeBarcodeFix);
  $("barcodeImagePrevious").addEventListener("click", () => moveBarcodeFixImage(-1));
  $("barcodeImageNext").addEventListener("click", () => moveBarcodeFixImage(1));
  $("barcodeCorrectionInput").addEventListener("input", renderBarcodeFixFeedback);
  $("barcodeCorrectionInput").addEventListener("keydown", (event) => {
    if (event.key === "Enter") saveBarcodeCorrection();
  });
  $("barcodeFixSave").addEventListener("click", saveBarcodeCorrection);
  $("barcodeFixModal").addEventListener("click", (event) => {
    if (event.target === $("barcodeFixModal")) closeBarcodeFix();
  });
  document.addEventListener("keydown", (event) => {
    if ($("barcodeFixModal").hidden) return;
    if (event.key === "Escape") closeBarcodeFix();
    if (event.key === "ArrowLeft") moveBarcodeFixImage(-1);
    if (event.key === "ArrowRight") moveBarcodeFixImage(1);
  });
  $("searchInput").addEventListener("keydown", (event) => {
    if (event.key === "Enter") searchDb();
  });
  $("retryApiButton").addEventListener("click", () => {
    if (state.selectedIndex !== null) {
      runExtraction(state.selectedIndex, retryModeForResult(state.results[state.selectedIndex] || {}));
    }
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
  $("groupingMode").addEventListener("change", () => {
    if (!state.products.length || state.tableMode === "saved") return;
    const allImages = state.products.flatMap((product) => product.allImages || product.images || []);
    state.products = groupFiles(allImages, $("groupingMode").value).map((images) => ({ allImages: images }));
    resetAfterGrouping(`Regrouped images using “${$("groupingMode").selectedOptions[0].textContent}”.`);
  });
  $("batchConcurrency").addEventListener("change", () => {
    const value = Math.max(1, Math.min(4, Number($("batchConcurrency").value || 2)));
    $("batchConcurrency").value = value;
  });
  $("numPredict").addEventListener("change", render);
  $("localPaddleProfile").addEventListener("change", () => {
    $("localPaddleProfile").dataset.userTouched = "1";
    if (state.localStatus) renderLocalStatus(state.localStatus);
  });
  $("externalPythonPath").addEventListener("input", () => {
    if (state.localStatus) renderLocalStatus(state.localStatus);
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
