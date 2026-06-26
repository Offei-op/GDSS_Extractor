#!/usr/bin/env python
from __future__ import annotations

import base64
import csv
import io
import json
import os
import re
import sqlite3
import tempfile
import threading
import time
import urllib.error
import urllib.request
import ast
import socket
import shutil
import subprocess
import importlib.util
import mimetypes
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse


APP_DIR = Path(__file__).resolve().parent
PUBLIC_DIR = APP_DIR / "public"
DOWNLOAD_DIR = APP_DIR / "downloads"
DB_PATH = APP_DIR / "imdb.sqlite3"
CONFIG_PATH = APP_DIR / "config.json"
LOCAL_RUNTIME_PATH = APP_DIR / "local_runtime.json"
PHONE_INBOX: list[dict] = []
GEMINI_MODEL = "gemini-2.5-flash-lite"
APP_VERSION = "2026.06.26.1"
GEMINI_FLASH_LITE_PRICING = {
    "currency": "USD",
    "model": GEMINI_MODEL,
    "input_per_1m": 0.10,
    "output_per_1m": 0.40,
    "source": "https://ai.google.dev/gemini-api/docs/pricing",
}
LOCAL_SETUP_LOG = APP_DIR / "local_setup.log"
LOCAL_SETUP_PROCESS: subprocess.Popen | None = None
SECURE_TUNNEL_PROCESS: subprocess.Popen | None = None
SECURE_TUNNEL_URL = ""
SECURE_TUNNEL_LOG = APP_DIR / "secure_tunnel.log"
SECURE_TUNNEL_LOG_HANDLE = None
EXTRACTION_STATUS = {
    "running": False,
    "product_id": "",
    "mode": "",
    "stage": "idle",
    "detail": "",
    "updated_at": "",
}

SCHEMA_KEYS = [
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
]

IMPORTANT_KEYS = ["ITEM_NAME", "BRAND", "WEIGHT", "PACKAGING_TYPE", "TYPE"]
OCR_ENGINE = None
OCR_ENGINE_MODEL: dict = {}

PACKAGING_CANONICAL = {
    "SACHET": "SACHET",
    "PLASTIC SACHET": "SACHET",
    "BOTTLE": "PLASTIC BOTTLE",
    "PLASTIC BOTTLE": "PLASTIC BOTTLE",
    "BOX": "BOX",
    "CARTON": "BOX",
    "JAR": "GLASS JAR",
    "GLASS JAR": "GLASS JAR",
    "TIN": "TIN",
    "TUB": "TUB",
    "CAN": "CAN",
    "POUCH": "POUCH",
    "BAR": "BAR",
    "WRAPPED": "WRAPPED",
    "PLASTIC BAG": "PLASTIC BAG",
}

PROMPT = """
You are an information extraction system for product cataloguing.

You will receive one or more product packaging images for the same product.

Return exactly one valid JSON object with these keys:
{
  "ITEM_NAME": "",
  "BARCODE": "",
  "MANUFACTURER": "",
  "BRAND": "",
  "WEIGHT": "",
  "PACKAGING_TYPE": "",
  "COUNTRY": "",
  "VARIANT": "",
  "TYPE": "",
  "FRAGRANCE_FLAVOR": "",
  "PROMOTION": "",
  "ADDONS": "",
  "TAGLINE": ""
}

Rules:
- Return JSON only.
- Do not explain anything.
- Do not wrap the JSON in markdown.
- Use empty string "" for missing or uncertain fields.
- Do not invent values that are not supported by the images.
- Keep BARCODE as digits only, with no spaces or dashes.
- Normalize WEIGHT to uppercase, e.g. "250G", "430G", "1.5 KG", "500 ML".
- PACKAGING_TYPE should be a short package description, e.g. "SACHET", "PLASTIC BOTTLE", "BOX", "GLASS JAR", "TIN", "TUB", "CAN", "POUCH", "BAR".
- ITEM_NAME must follow this format when fields are known: "[product name] [weight] [package type] [manufacturer]".
- Product name should be the clean catalog product name, usually BRAND + TYPE + VARIANT or FRAGRANCE_FLAVOR.
- Use uppercase for ITEM_NAME.
""".strip()

LOCAL_PIPELINE_PROMPT = """
You are an information extraction system for product cataloguing.

You will receive OCR text extracted from product packaging.

Your task is to extract product information and return exactly one valid JSON object with these keys:

{
  "ITEM_NAME": "",
  "BARCODE": "",
  "MANUFACTURER": "",
  "BRAND": "",
  "WEIGHT": "",
  "PACKAGING_TYPE": "",
  "COUNTRY": "",
  "VARIANT": "",
  "TYPE": "",
  "FRAGRANCE_FLAVOR": "",
  "PROMOTION": "",
  "ADDONS": "",
  "TAGLINE": ""
}

Rules:
- Return JSON only.
- Do not explain anything.
- Do not wrap the JSON in markdown.
- Use empty string "" for missing or uncertain fields.
- Do not invent values that are not supported by the OCR text.
- Keep BARCODE as digits only, with no spaces or dashes.
- Normalize WEIGHT to uppercase, e.g. "250G", "430G", "1.5 KG", "500 ML".
- PACKAGING_TYPE must be one of:
  "SACHET", "PLASTIC BOTTLE", "BOX", "GLASS JAR", "TIN", "TUB", "TETRA PAK", "CAN", "PLASTIC BAG", "WRAPPED", "POUCH"

ITEM_NAME rules:
- ITEM_NAME must follow this exact format:
  "[product name] [weight] [package type] [manufacturer]"
- Product name should be the clean catalog product name, usually BRAND + TYPE + VARIANT or FRAGRANCE_FLAVOR.
- Include WEIGHT, PACKAGING_TYPE, and MANUFACTURER in ITEM_NAME only if known.
- Do not include empty placeholders.
- Use uppercase for ITEM_NAME.
- Do not include barcode, country, address, ingredients, or tagline in ITEM_NAME.

Field rules:
- BRAND should be the visible product brand, not the manufacturer unless they are clearly the same.
- MANUFACTURER should be the company that manufactured, packed, or distributed the product.
- COUNTRY should be the country of manufacture, origin, or packing if stated.
- TYPE should be the short product category, e.g. "SOAP", "MARGARINE", "MAYONNAISE", "BUTTER", "MILK", "JUICE".
- VARIANT is the product version, e.g. "ORIGINAL", "LOW FAT", "ROSE", "LEMON".
- FRAGRANCE_FLAVOR is the scent or taste, e.g. "ROSE", "VANILLA", "CHOCOLATE"; leave empty if not applicable.
- PROMOTION is on-pack promotion text only, e.g. "50% OFF", "BUY 1 GET 1 FREE".
- ADDONS are extra pack contents or features, e.g. "SPOON INCLUDED".
- TAGLINE is a short descriptive or marketing phrase printed on the package.

BARCODE rules:
- Extract BARCODE from OCR text when there is a likely barcode-like numeric sequence.
- Barcode OCR may contain spaces, dashes, quotes, apostrophes, dots, commas, or brackets between digits.
- If digits are split by quotes because barcode bars appear between numbers, join the digit groups.
  Example: 6"73434"2334534 -> 6734342334534
- Remove all non-digit characters from likely barcode candidates.
- A valid barcode candidate is usually 8, 12, 13, or 14 digits long.
- Prefer 13-digit numbers when available because many product barcodes are EAN-13.
- Do not use phone numbers, dates, prices, weights, addresses, or registration codes as barcodes.
- If multiple barcode-like candidates exist, choose the one closest to barcode-related OCR patterns or the longest valid barcode-like number.
- If no candidate has 8, 12, 13, or 14 digits, return "".
""".strip()


def json_response(handler: BaseHTTPRequestHandler, status: int, payload: dict) -> None:
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    handler.send_response(status)
    handler.send_header("Content-Type", "application/json; charset=utf-8")
    handler.send_header("Content-Length", str(len(body)))
    handler.end_headers()
    handler.wfile.write(body)


def set_extraction_status(
    stage: str,
    detail: str = "",
    *,
    running: bool = True,
    product_id: str = "",
    mode: str = "",
) -> None:
    EXTRACTION_STATUS.update(
        {
            "running": running,
            "product_id": product_id or EXTRACTION_STATUS.get("product_id", ""),
            "mode": mode or EXTRACTION_STATUS.get("mode", ""),
            "stage": stage,
            "detail": detail,
            "updated_at": time.strftime("%Y-%m-%d %H:%M:%S"),
        }
    )


def text_response(handler: BaseHTTPRequestHandler, status: int, text: str, content_type: str) -> None:
    body = text.encode("utf-8")
    handler.send_response(status)
    handler.send_header("Content-Type", content_type)
    handler.send_header("Content-Length", str(len(body)))
    handler.end_headers()
    handler.wfile.write(body)


def svg_response(handler: BaseHTTPRequestHandler, status: int, text: str) -> None:
    body = text.encode("utf-8")
    handler.send_response(status)
    handler.send_header("Content-Type", "image/svg+xml; charset=utf-8")
    handler.send_header("Content-Length", str(len(body)))
    handler.send_header("Cache-Control", "no-store")
    handler.end_headers()
    handler.wfile.write(body)


def bytes_response(
    handler: BaseHTTPRequestHandler,
    status: int,
    body: bytes,
    content_type: str,
    filename: str | None = None,
) -> None:
    handler.send_response(status)
    handler.send_header("Content-Type", content_type)
    handler.send_header("Content-Length", str(len(body)))
    handler.send_header("Cache-Control", "no-store")
    if filename:
        handler.send_header("Content-Disposition", f'attachment; filename="{filename}"')
    handler.end_headers()
    handler.wfile.write(body)


def init_db() -> None:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    with sqlite3.connect(DB_PATH) as conn:
        cols = ", ".join(f"{key} TEXT" for key in SCHEMA_KEYS)
        conn.execute(
            f"""
            CREATE TABLE IF NOT EXISTS imdb_records (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                product_id TEXT,
                source TEXT,
                model TEXT,
                confidence REAL,
                latency_s REAL,
                image_names TEXT,
                created_at TEXT,
                updated_at TEXT,
                {cols}
            )
            """
        )
        conn.execute("CREATE INDEX IF NOT EXISTS idx_imdb_barcode ON imdb_records(BARCODE)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_imdb_brand ON imdb_records(BRAND)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_imdb_type ON imdb_records(TYPE)")
        try:
            conn.execute("ALTER TABLE imdb_records ADD COLUMN dedupe_key TEXT")
        except sqlite3.OperationalError:
            pass
        backfill_dedupe_keys(conn)
        remove_existing_duplicates(conn)
        conn.execute("CREATE UNIQUE INDEX IF NOT EXISTS ux_imdb_barcode_nonempty ON imdb_records(BARCODE) WHERE BARCODE <> ''")
        conn.execute("CREATE UNIQUE INDEX IF NOT EXISTS ux_imdb_dedupe_nonempty ON imdb_records(dedupe_key) WHERE dedupe_key <> ''")


def backfill_dedupe_keys(conn: sqlite3.Connection) -> None:
    rows = conn.execute(
        f"SELECT id, {', '.join(SCHEMA_KEYS)} FROM imdb_records WHERE dedupe_key IS NULL OR dedupe_key = ''"
    ).fetchall()
    for row in rows:
        record = {key: row[idx + 1] or "" for idx, key in enumerate(SCHEMA_KEYS)}
        dedupe_key = make_dedupe_key(normalize_central_record(record))
        conn.execute("UPDATE imdb_records SET dedupe_key = ? WHERE id = ?", (dedupe_key, row[0]))


def remove_existing_duplicates(conn: sqlite3.Connection) -> None:
    conn.execute(
        """
        DELETE FROM imdb_records
        WHERE BARCODE <> ''
          AND id NOT IN (SELECT MAX(id) FROM imdb_records WHERE BARCODE <> '' GROUP BY BARCODE)
          AND BARCODE IN (SELECT BARCODE FROM imdb_records WHERE BARCODE <> '' GROUP BY BARCODE HAVING COUNT(*) > 1)
        """
    )
    conn.execute(
        """
        DELETE FROM imdb_records
        WHERE dedupe_key <> ''
          AND id NOT IN (SELECT MAX(id) FROM imdb_records WHERE dedupe_key <> '' GROUP BY dedupe_key)
          AND dedupe_key IN (SELECT dedupe_key FROM imdb_records WHERE dedupe_key <> '' GROUP BY dedupe_key HAVING COUNT(*) > 1)
        """
    )


def read_config() -> dict:
    if not CONFIG_PATH.exists():
        return {}
    try:
        return json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, OSError):
        return {}


def write_config(config: dict) -> None:
    CONFIG_PATH.write_text(json.dumps(config, indent=2), encoding="utf-8")


def read_local_runtime() -> dict:
    if not LOCAL_RUNTIME_PATH.exists():
        return {
            "profile": "cpu",
            "runtime_file": str(LOCAL_RUNTIME_PATH),
            "runtime_file_exists": False,
        }
    try:
        payload = json.loads(LOCAL_RUNTIME_PATH.read_text(encoding="utf-8-sig"))
        profile = str(payload.get("profile") or "cpu").lower()
        if profile not in {"cpu", "gpu", "external"}:
            profile = "cpu"
        runtime = {
            "profile": profile,
            "runtime_file": str(LOCAL_RUNTIME_PATH),
            "runtime_file_exists": True,
        }
        if profile == "external":
            runtime["python"] = str(payload.get("python") or "").strip()
        return runtime
    except (json.JSONDecodeError, OSError) as exc:
        return {
            "profile": "cpu",
            "runtime_file": str(LOCAL_RUNTIME_PATH),
            "runtime_file_exists": LOCAL_RUNTIME_PATH.exists(),
            "runtime_file_error": str(exc),
        }


def masked_key(value: str) -> str:
    if not value:
        return ""
    if len(value) <= 8:
        return "*" * len(value)
    return f"{value[:4]}...{value[-4:]}"


def normalize_central_record(record: dict) -> dict:
    normalized = normalize_record(record)
    for key in ["BRAND", "TYPE", "VARIANT", "FRAGRANCE_FLAVOR"]:
        normalized[key] = re.sub(r"\s+", " ", normalized.get(key, "")).strip()
    normalized["PACKAGING_TYPE"] = canonical_packaging(normalized.get("PACKAGING_TYPE", ""))
    normalized["COUNTRY"] = normalize_country(normalized.get("COUNTRY", ""))
    normalized["WEIGHT"] = normalize_weight(normalized.get("WEIGHT", ""))
    normalized["ITEM_NAME"] = build_item_name(normalized)
    return normalized


def canonical_packaging(value: str) -> str:
    value = re.sub(r"\s+", " ", (value or "").upper()).strip()
    return PACKAGING_CANONICAL.get(value, value)


def normalize_country(value: str) -> str:
    value = re.sub(r"\s+", " ", (value or "")).strip()
    aliases = {
        "PRC": "CHINA",
        "P.R.C": "CHINA",
        "PEOPLE'S REPUBLIC OF CHINA": "CHINA",
        "COTE D'IVOIRE": "COTE D'IVOIRE",
        "CÔTE D'IVOIRE": "COTE D'IVOIRE",
    }
    return aliases.get(value.upper(), value.upper())


def normalize_weight(value: str) -> str:
    value = re.sub(r"\s+", " ", (value or "").upper()).strip()
    value = re.sub(r"(\d)\s*(G|KG|ML|L)\b", r"\1\2", value)
    return value


def build_item_name(record: dict) -> str:
    current = (record.get("ITEM_NAME") or "").strip()
    if current:
        return re.sub(r"\s+", " ", current.upper())
    parts = [
        record.get("BRAND", ""),
        record.get("TYPE", ""),
        record.get("VARIANT", "") or record.get("FRAGRANCE_FLAVOR", ""),
        record.get("WEIGHT", ""),
        record.get("PACKAGING_TYPE", ""),
        record.get("MANUFACTURER", ""),
    ]
    return re.sub(r"\s+", " ", " ".join(p for p in parts if p).upper()).strip()


def make_dedupe_key(record: dict) -> str:
    if record.get("BARCODE", "").strip():
        return ""
    parts = [
        record.get("BRAND", ""),
        record.get("TYPE", ""),
        record.get("WEIGHT", ""),
        record.get("PACKAGING_TYPE", ""),
        record.get("MANUFACTURER", ""),
    ]
    key = "|".join(re.sub(r"\W+", "", (part or "").upper()) for part in parts)
    return key if any(part for part in key.split("|")) else ""


def duplicate_hints(record: dict) -> list[dict]:
    init_db()
    barcode = record.get("BARCODE", "").strip()
    brand = record.get("BRAND", "").strip()
    weight = record.get("WEIGHT", "").strip()
    hints = []
    with sqlite3.connect(DB_PATH) as conn:
        conn.row_factory = sqlite3.Row
        if barcode:
            rows = conn.execute(
                "SELECT id, ITEM_NAME, BARCODE, BRAND, WEIGHT, PACKAGING_TYPE FROM imdb_records WHERE BARCODE = ? LIMIT 5",
                (barcode,),
            ).fetchall()
            hints.extend(dict(row) | {"reason": "same barcode"} for row in rows)
        if brand and weight:
            rows = conn.execute(
                """
                SELECT id, ITEM_NAME, BARCODE, BRAND, WEIGHT, PACKAGING_TYPE
                FROM imdb_records
                WHERE UPPER(BRAND) = UPPER(?) AND UPPER(WEIGHT) = UPPER(?)
                LIMIT 5
                """,
                (brand, weight),
            ).fetchall()
            seen = {hint["id"] for hint in hints}
            hints.extend((dict(row) | {"reason": "same brand and weight"}) for row in rows if row["id"] not in seen)
    return hints


def save_records(results: list[dict]) -> int:
    init_db()
    now = time.strftime("%Y-%m-%d %H:%M:%S")
    count = 0
    updated = 0
    with sqlite3.connect(DB_PATH) as conn:
        for result in results:
            record = normalize_central_record(result.get("record", {}))
            dedupe_key = make_dedupe_key(record)
            values = {
                "product_id": result.get("product_id", ""),
                "source": result.get("source", ""),
                "model": result.get("model", ""),
                "confidence": result.get("confidence", 0),
                "latency_s": result.get("latency_s", 0),
                "image_names": "|".join(result.get("image_names", [])),
                "created_at": now,
                "updated_at": now,
                "dedupe_key": dedupe_key,
                **record,
            }
            cols = list(values.keys())
            existing_id = find_existing_record_id(conn, record, dedupe_key)
            if existing_id:
                update_cols = [col for col in cols if col not in {"created_at"}]
                assignments = ", ".join(f"{col} = ?" for col in update_cols)
                conn.execute(
                    f"UPDATE imdb_records SET {assignments} WHERE id = ?",
                    [values[col] for col in update_cols] + [existing_id],
                )
                updated += 1
            else:
                placeholders = ", ".join("?" for _ in cols)
                conn.execute(
                    f"INSERT INTO imdb_records ({', '.join(cols)}) VALUES ({placeholders})",
                    [values[col] for col in cols],
                )
                count += 1
    return {"inserted": count, "updated": updated}


def get_record(record_id: int) -> dict | None:
    init_db()
    with sqlite3.connect(DB_PATH) as conn:
        conn.row_factory = sqlite3.Row
        row = conn.execute("SELECT * FROM imdb_records WHERE id = ?", (record_id,)).fetchone()
    return dict(row) if row else None


def update_record(record_id: int, record: dict) -> dict:
    init_db()
    normalized = normalize_central_record(record)
    dedupe_key = make_dedupe_key(normalized)
    now = time.strftime("%Y-%m-%d %H:%M:%S")
    with sqlite3.connect(DB_PATH) as conn:
        exists = conn.execute("SELECT id FROM imdb_records WHERE id = ?", (record_id,)).fetchone()
        if not exists:
            raise KeyError("Saved IMDB record not found.")

        barcode = normalized.get("BARCODE", "").strip()
        if barcode:
            duplicate = conn.execute(
                "SELECT id FROM imdb_records WHERE BARCODE = ? AND id <> ? LIMIT 1",
                (barcode, record_id),
            ).fetchone()
            if duplicate:
                raise ValueError(f"Another saved record already uses barcode {barcode}.")

        if dedupe_key:
            duplicate = conn.execute(
                "SELECT id FROM imdb_records WHERE dedupe_key = ? AND id <> ? LIMIT 1",
                (dedupe_key, record_id),
            ).fetchone()
            if duplicate:
                raise ValueError("Another saved record already matches this brand/type/weight/package/manufacturer key.")

        assignments = ", ".join(f"{key} = ?" for key in SCHEMA_KEYS)
        conn.execute(
            f"UPDATE imdb_records SET {assignments}, dedupe_key = ?, updated_at = ? WHERE id = ?",
            [normalized[key] for key in SCHEMA_KEYS] + [dedupe_key, now, record_id],
        )
    updated = get_record(record_id)
    if not updated:
        raise KeyError("Saved IMDB record not found after update.")
    return updated


def delete_record(record_id: int) -> bool:
    init_db()
    with sqlite3.connect(DB_PATH) as conn:
        cursor = conn.execute("DELETE FROM imdb_records WHERE id = ?", (record_id,))
    return cursor.rowcount > 0


def find_existing_record_id(conn: sqlite3.Connection, record: dict, dedupe_key: str) -> int | None:
    barcode = record.get("BARCODE", "").strip()
    if barcode:
        row = conn.execute("SELECT id FROM imdb_records WHERE BARCODE = ? LIMIT 1", (barcode,)).fetchone()
        if row:
            return int(row[0])
    if dedupe_key:
        row = conn.execute("SELECT id FROM imdb_records WHERE dedupe_key = ? LIMIT 1", (dedupe_key,)).fetchone()
        if row:
            return int(row[0])
    return None


def search_records(query: str = "", limit: int = 100) -> list[dict]:
    init_db()
    query = (query or "").strip()
    with sqlite3.connect(DB_PATH) as conn:
        conn.row_factory = sqlite3.Row
        if query:
            like = f"%{query}%"
            rows = conn.execute(
                """
                SELECT * FROM imdb_records
                WHERE ITEM_NAME LIKE ? OR BARCODE LIKE ? OR BRAND LIKE ? OR TYPE LIKE ?
                   OR PACKAGING_TYPE LIKE ? OR MANUFACTURER LIKE ?
                ORDER BY id DESC
                LIMIT ?
                """,
                (like, like, like, like, like, like, limit),
            ).fetchall()
        else:
            rows = conn.execute("SELECT * FROM imdb_records ORDER BY id DESC LIMIT ?", (limit,)).fetchall()
    return [dict(row) for row in rows]


def clear_records() -> int:
    init_db()
    with sqlite3.connect(DB_PATH) as conn:
        count = conn.execute("SELECT COUNT(*) FROM imdb_records").fetchone()[0]
        conn.execute("DELETE FROM imdb_records")
    return int(count)


def local_pipeline_status() -> dict:
    runtime = read_local_runtime()
    if runtime.get("profile") == "external":
        checks = {
            "paddleocr": check_external_paddle(runtime.get("python", "")),
            "paddle": {"ok": True, "message": "provided by external Python"},
            "pyzbar": check_python_import("pyzbar.pyzbar"),
            "pillow": check_python_import("PIL"),
            "ollama": check_ollama(),
            "model": check_ollama_model("mymodel"),
        }
        ready = all(item["ok"] for item in checks.values())
        running = LOCAL_SETUP_PROCESS is not None and LOCAL_SETUP_PROCESS.poll() is None
        return {
            "ready": ready,
            "running": running,
            "runtime": runtime,
            "checks": checks,
            "logTail": read_setup_log_tail(),
        }
    checks = {
        "paddleocr": check_python_import("paddleocr"),
        "paddle": check_python_import("paddle"),
        "pyzbar": check_python_import("pyzbar.pyzbar"),
        "pillow": check_python_import("PIL"),
        "ollama": check_ollama(),
        "model": check_ollama_model("mymodel"),
    }
    ready = all(item["ok"] for item in checks.values())
    running = LOCAL_SETUP_PROCESS is not None and LOCAL_SETUP_PROCESS.poll() is None
    return {
        "ready": ready,
        "running": running,
        "runtime": runtime,
        "checks": checks,
        "logTail": read_setup_log_tail(),
    }


def check_python_import(module: str) -> dict:
    spec = importlib.util.find_spec(module)
    if spec:
        return {"ok": True, "message": "installed"}
    return {"ok": False, "message": "not installed"}


def check_external_paddle(python_exe: str) -> dict:
    if not python_exe or not Path(python_exe).exists():
        return {"ok": False, "message": "external python.exe not configured"}
    return {"ok": True, "message": "configured; Install/Apply verifies PaddleOCR on gpu:0"}


def check_ollama() -> dict:
    if not shutil.which("ollama"):
        return {"ok": False, "message": "ollama command not found"}
    try:
        urllib.request.urlopen("http://127.0.0.1:11434/api/tags", timeout=2).read()
        return {"ok": True, "message": "available"}
    except Exception as exc:
        return {"ok": False, "message": f"ollama installed but not responding: {exc}"}


def check_ollama_model(name: str) -> dict:
    try:
        with urllib.request.urlopen("http://127.0.0.1:11434/api/tags", timeout=2) as response:
            payload = json.loads(response.read().decode("utf-8"))
        names = [model.get("name", "").split(":")[0] for model in payload.get("models", [])]
        return {"ok": name in names, "message": "available" if name in names else f"{name} not found"}
    except Exception as exc:
        return {"ok": False, "message": str(exc)}


def read_setup_log_tail() -> str:
    if not LOCAL_SETUP_LOG.exists():
        return ""
    text = LOCAL_SETUP_LOG.read_text(encoding="utf-8", errors="replace")
    return text[-4000:]


def phone_gateway_port() -> int:
    default = int(os.environ.get("GDSS_PORT", "8765")) + 1
    return int(os.environ.get("GDSS_PHONE_GATEWAY_PORT", str(default)))


def get_phone_url() -> str:
    configured = os.environ.get("GDSS_PUBLIC_URL", "").strip().rstrip("/")
    if configured:
        return f"{configured}/phone"
    if SECURE_TUNNEL_URL and SECURE_TUNNEL_PROCESS is not None and SECURE_TUNNEL_PROCESS.poll() is None:
        return f"{SECURE_TUNNEL_URL.rstrip('/')}/phone"
    port = int(os.environ.get("GDSS_PORT", "8765"))
    return f"http://{get_lan_ip()}:{port}/phone"


def find_cloudflared() -> str:
    found = shutil.which("cloudflared")
    if found:
        return found
    candidates = [
        Path(os.environ.get("LOCALAPPDATA", "")) / "Microsoft" / "WinGet" / "Links" / "cloudflared.exe",
        Path(os.environ.get("ProgramFiles", "")) / "cloudflared" / "cloudflared.exe",
        Path(os.environ.get("ProgramFiles(x86)", "")) / "cloudflared" / "cloudflared.exe",
    ]
    for candidate in candidates:
        if candidate.exists():
            return str(candidate)
    return ""


def secure_tunnel_status() -> dict:
    running = SECURE_TUNNEL_PROCESS is not None and SECURE_TUNNEL_PROCESS.poll() is None
    return {
        "available": bool(find_cloudflared()),
        "running": running,
        "secure": get_phone_url().startswith("https://"),
        "url": get_phone_url(),
        "logTail": SECURE_TUNNEL_LOG.read_text(encoding="utf-8", errors="replace")[-2000:]
        if SECURE_TUNNEL_LOG.exists()
        else "",
    }


def start_secure_tunnel() -> dict:
    global SECURE_TUNNEL_PROCESS, SECURE_TUNNEL_URL, SECURE_TUNNEL_LOG_HANDLE

    if SECURE_TUNNEL_PROCESS is not None and SECURE_TUNNEL_PROCESS.poll() is None and SECURE_TUNNEL_URL:
        return {"ok": True, "message": "Secure phone link is already running.", **secure_tunnel_status()}

    executable = find_cloudflared()
    if not executable:
        return {
            "ok": False,
            "error": "Cloudflared is not installed. Run setup_secure_phone.bat once, then restart the app.",
            **secure_tunnel_status(),
        }

    SECURE_TUNNEL_URL = ""
    SECURE_TUNNEL_LOG.write_text("", encoding="utf-8")
    SECURE_TUNNEL_LOG_HANDLE = SECURE_TUNNEL_LOG.open("a", encoding="utf-8")
    command = [
        executable,
        "tunnel",
        "--url",
        f"http://127.0.0.1:{phone_gateway_port()}",
        "--no-autoupdate",
    ]
    try:
        SECURE_TUNNEL_PROCESS = subprocess.Popen(
            command,
            cwd=str(APP_DIR),
            stdout=SECURE_TUNNEL_LOG_HANDLE,
            stderr=subprocess.STDOUT,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except OSError as exc:
        return {"ok": False, "error": f"Could not start Cloudflare Tunnel: {exc}", **secure_tunnel_status()}

    pattern = re.compile(r"https://[a-z0-9-]+\.trycloudflare\.com", re.IGNORECASE)
    for _ in range(80):
        if SECURE_TUNNEL_PROCESS.poll() is not None:
            break
        time.sleep(0.25)
        log_text = SECURE_TUNNEL_LOG.read_text(encoding="utf-8", errors="replace")
        match = pattern.search(log_text)
        if match:
            SECURE_TUNNEL_URL = match.group(0)
            return {"ok": True, "message": "Secure HTTPS phone link is ready.", **secure_tunnel_status()}

    return {
        "ok": False,
        "error": "The secure tunnel did not produce an HTTPS URL. Check secure_tunnel.log and try again.",
        **secure_tunnel_status(),
    }


def start_local_setup(profile: str = "cpu", external_python: str = "") -> dict:
    global LOCAL_SETUP_PROCESS
    profile = profile if profile in {"cpu", "gpu", "external"} else "cpu"
    if LOCAL_SETUP_PROCESS is not None and LOCAL_SETUP_PROCESS.poll() is None:
        return {"ok": True, "running": True, "message": "Local setup is already running."}
    script = APP_DIR / "setup_local.ps1"
    if not script.exists():
        return {"ok": False, "message": "setup_local.ps1 was not found."}
    LOCAL_SETUP_LOG.write_text(f"Starting Local Pipeline setup ({profile})...\n", encoding="utf-8")
    log = LOCAL_SETUP_LOG.open("a", encoding="utf-8")
    LOCAL_SETUP_PROCESS = subprocess.Popen(
        [
            "powershell.exe",
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            str(script),
            "-Profile",
            profile,
            "-ExternalPython",
            external_python,
        ],
        cwd=str(APP_DIR),
        stdout=log,
        stderr=subprocess.STDOUT,
        creationflags=subprocess.CREATE_NO_WINDOW if hasattr(subprocess, "CREATE_NO_WINDOW") else 0,
    )
    return {"ok": True, "running": True, "message": f"Local setup started ({profile})."}


def parse_jsonish(text: str) -> dict | None:
    text = (text or "").strip()
    text = re.sub(r"^```(?:json)?", "", text, flags=re.IGNORECASE).strip()
    text = re.sub(r"```$", "", text).strip()
    candidates = [text]
    candidates.extend(extract_balanced_objects(text))

    # If token concatenation produced {...}{...}, try splitting at object boundaries.
    candidates.extend(part for part in re.split(r"(?<=\})\s*(?=\{)", text) if part.strip())

    for candidate in dedupe_candidates(candidates):
        parsed = try_parse_mapping(candidate)
        if parsed is not None:
            return parsed

    # Last-resort repair for a truncated final brace.
    if text.count("{") > text.count("}"):
        repaired = text + ("}" * (text.count("{") - text.count("}")))
        for candidate in dedupe_candidates([repaired] + extract_balanced_objects(repaired)):
            parsed = try_parse_mapping(candidate)
            if parsed is not None:
                return parsed

    return None


def dedupe_candidates(candidates: list[str]) -> list[str]:
    seen = set()
    output = []
    for candidate in candidates:
        candidate = candidate.strip().strip("`").strip()
        if candidate and candidate not in seen:
            output.append(candidate)
            seen.add(candidate)
    return output


def try_parse_mapping(candidate: str) -> dict | None:
    candidate = normalize_model_text(candidate)
    try:
        parsed = json.loads(candidate)
        return parsed if isinstance(parsed, dict) else None
    except json.JSONDecodeError:
        pass

    try:
        parsed = ast.literal_eval(candidate)
        return parsed if isinstance(parsed, dict) else None
    except (SyntaxError, ValueError):
        return None


def normalize_model_text(text: str) -> str:
    return (
        text.strip()
        .replace("\u201c", '"')
        .replace("\u201d", '"')
        .replace("\u2018", "'")
        .replace("\u2019", "'")
        .replace("None", "null")
        .replace("True", "true")
        .replace("False", "false")
    )


def extract_balanced_objects(text: str) -> list[str]:
    objects = []
    start = None
    depth = 0
    in_string = False
    quote = ""
    escaped = False

    for idx, char in enumerate(text):
        if in_string:
            if escaped:
                escaped = False
            elif char == "\\":
                escaped = True
            elif char == quote:
                in_string = False
            continue

        if char in {'"', "'"}:
            in_string = True
            quote = char
            continue

        if char == "{":
            if depth == 0:
                start = idx
            depth += 1
        elif char == "}" and depth:
            depth -= 1
            if depth == 0 and start is not None:
                objects.append(text[start : idx + 1])
                start = None

    return objects


def normalize_record(parsed: dict | None) -> dict:
    record = {key: "" for key in SCHEMA_KEYS}
    if isinstance(parsed, dict):
        for key in SCHEMA_KEYS:
            value = parsed.get(key, "")
            record[key] = "" if value is None else str(value)
    record["BARCODE"] = re.sub(r"\D", "", record["BARCODE"])
    record["WEIGHT"] = record["WEIGHT"].upper().strip()
    record["ITEM_NAME"] = record["ITEM_NAME"].upper().strip()
    return record


def validate_barcode(value: str) -> dict:
    """Validate a GTIN-8, UPC-A/GTIN-12, EAN-13, or GTIN-14 check digit."""
    barcode = re.sub(r"\D", "", str(value or ""))
    result = {
        "barcode": barcode,
        "status": "missing",
        "valid": False,
        "symbology": "",
        "expected_check_digit": "",
        "actual_check_digit": barcode[-1:] if barcode else "",
        "message": "No barcode detected.",
    }
    if not barcode:
        return result

    symbologies = {
        8: "GTIN-8",
        12: "UPC-A / GTIN-12",
        13: "EAN-13 / GTIN-13",
        14: "GTIN-14",
    }
    symbology = symbologies.get(len(barcode), "")
    result["symbology"] = symbology
    if not symbology:
        result["status"] = "invalid_length"
        result["message"] = "Barcode must contain 8, 12, 13, or 14 digits."
        return result

    payload = barcode[:-1]
    weighted_sum = sum(
        int(digit) * (3 if index % 2 == 0 else 1)
        for index, digit in enumerate(reversed(payload))
    )
    expected = str((10 - (weighted_sum % 10)) % 10)
    result["expected_check_digit"] = expected
    if barcode[-1] != expected:
        result["status"] = "invalid_checksum"
        result["message"] = f"Invalid {symbology} check digit; expected {expected}."
        return result

    result["status"] = "valid"
    result["valid"] = True
    result["message"] = f"Valid {symbology} barcode."
    return result


def reconcile_barcodes(model_value: str, scanner_value: str) -> dict:
    model = validate_barcode(model_value)
    scanner = validate_barcode(scanner_value)
    conflict = bool(model["barcode"] and scanner["barcode"] and model["barcode"] != scanner["barcode"])

    if scanner["valid"]:
        chosen = dict(scanner)
        source = "scanner"
    elif model["valid"]:
        chosen = dict(model)
        source = "model"
    elif scanner["barcode"]:
        chosen = dict(scanner)
        source = "scanner"
    else:
        chosen = dict(model)
        source = "model" if model["barcode"] else "none"

    chosen.update(
        {
            "source": source,
            "conflict": conflict,
            "model_barcode": model["barcode"],
            "scanner_barcode": scanner["barcode"],
            "model_valid": model["valid"],
            "scanner_valid": scanner["valid"],
        }
    )
    if conflict:
        chosen["message"] = (
            f"Scanner/model conflict. Using {source} barcode {chosen['barcode']}. "
            f"Scanner: {scanner['barcode']}; model: {model['barcode']}."
        )
    return chosen


def confidence(record: dict) -> tuple[float, list[str]]:
    missing = [key for key in IMPORTANT_KEYS if not record.get(key, "").strip()]
    filled_score = (len(IMPORTANT_KEYS) - len(missing)) / len(IMPORTANT_KEYS)
    barcode_bonus = 0.10 if validate_barcode(record.get("BARCODE", ""))["valid"] else 0.0
    return min(1.0, filled_score + barcode_bonus), missing


def gemini_cost_estimate(usage: dict | None, attempts: int = 1) -> dict:
    usage = usage or {}
    input_tokens = int(usage.get("promptTokenCount") or usage.get("inputTokenCount") or 0)
    output_tokens = int(usage.get("candidatesTokenCount") or usage.get("outputTokenCount") or 0)
    total_tokens = int(usage.get("totalTokenCount") or (input_tokens + output_tokens))
    input_cost = input_tokens * GEMINI_FLASH_LITE_PRICING["input_per_1m"] / 1_000_000
    output_cost = output_tokens * GEMINI_FLASH_LITE_PRICING["output_per_1m"] / 1_000_000
    return {
        "model": GEMINI_MODEL,
        "currency": GEMINI_FLASH_LITE_PRICING["currency"],
        "pricing_source": GEMINI_FLASH_LITE_PRICING["source"],
        "input_per_1m": GEMINI_FLASH_LITE_PRICING["input_per_1m"],
        "output_per_1m": GEMINI_FLASH_LITE_PRICING["output_per_1m"],
        "input_tokens": input_tokens,
        "output_tokens": output_tokens,
        "total_tokens": total_tokens,
        "attempts": attempts,
        "usd": round(input_cost + output_cost, 8),
        "basis": "Gemini usageMetadata token counts returned by the API.",
    }


def local_cost_estimate() -> dict:
    return {
        "model": "local-pipeline",
        "currency": "USD",
        "pricing_source": "",
        "input_per_1m": 0,
        "output_per_1m": 0,
        "input_tokens": 0,
        "output_tokens": 0,
        "total_tokens": 0,
        "attempts": 1,
        "usd": 0,
        "basis": "No external API token charge; local electricity/hardware costs are not metered by the app.",
    }


def image_payloads(images: list[dict]) -> list[str]:
    payloads = []
    for image in images:
        data = image.get("data", "")
        if "," in data:
            data = data.split(",", 1)[1]
        payloads.append(data)
    return payloads


def call_ollama_text(content: str, settings: dict, prompt: str) -> tuple[str, dict]:
    host = settings.get("ollamaHost") or "http://localhost:11434"
    model = settings.get("localModel") or "mymodel"
    payload = {
        "model": model,
        "stream": False,
        "messages": [
            {"role": "system", "content": prompt},
            {
                "role": "user",
                "content": content,
            }
        ],
        "options": {
            "temperature": 0.0,
            "top_p": 0.9,
            "num_ctx": int(settings.get("numCtx") or 4096),
        },
    }
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        f"{host.rstrip('/')}/api/chat",
        data=data,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=600) as response:
            result = json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"Ollama HTTP {exc.code}: {body}") from exc
    except urllib.error.URLError as exc:
        raise RuntimeError(
            f"Could not reach Ollama at {host}. Start Ollama or check the Ollama host setting. Details: {exc}"
        ) from exc
    return result.get("message", {}).get("content", ""), {"provider": "ollama", "model": model}


def ocr_engine_candidates(device: str) -> list[dict]:
    return [
        {
            "lang": "en",
            "device": device,
            "ocr_version": "PP-OCRv6",
            "text_detection_model_name": "PP-OCRv6_medium_det",
            "text_recognition_model_name": "PP-OCRv6_medium_rec",
            "use_doc_orientation_classify": False,
            "use_doc_unwarping": False,
            "use_textline_orientation": False,
        },
    ]


def get_ocr_engine(start_index: int | None = None):
    global OCR_ENGINE, OCR_ENGINE_MODEL
    if OCR_ENGINE is not None:
        return OCR_ENGINE

    # Mirrors the notebook workaround for environments where torch import confuses Paddle startup.
    import importlib.util

    real_find_spec = importlib.util.find_spec

    def find_spec_without_torch(name, *args, **kwargs):
        if name == "torch" or name.startswith("torch."):
            return None
        return real_find_spec(name, *args, **kwargs)

    importlib.util.find_spec = find_spec_without_torch
    try:
        try:
            import paddle
            from paddleocr import PaddleOCR
        except Exception as exc:
            raise RuntimeError(
                "Local pipeline requires PaddleOCR and PaddlePaddle. Install/repair paddleocr + paddlepaddle, "
                f"or use API Vision mode. Import error: {exc}"
            ) from exc

        runtime = read_local_runtime()
        if runtime.get("profile") == "gpu":
            try:
                paddle.set_device("gpu:0")
                device = "gpu:0"
            except Exception as exc:
                raise RuntimeError(
                    "Local runtime is set to GPU, but Paddle could not select gpu:0. "
                    "Repair GPU setup or reinstall Local Pipeline with CPU profile. "
                    f"Details: {exc}"
                ) from exc
        else:
            try:
                paddle.set_device("cpu")
            except Exception:
                pass
            device = "cpu"

        accuracy_first_options = ocr_engine_candidates(device)
        last_error = None
        for options in accuracy_first_options:
            try:
                model_label = options.get("ocr_version", "PaddleOCR default")
                set_extraction_status(
                    "ocr_model_init",
                    f"Initializing {model_label}. First run may download OCR model files and can take several minutes.",
                )
                OCR_ENGINE = PaddleOCR(**options)
                OCR_ENGINE_MODEL = {
                    "ocr_version": options.get("ocr_version", "default"),
                    "text_detection_model_name": options.get("text_detection_model_name", "default"),
                    "text_recognition_model_name": options.get("text_recognition_model_name", "default"),
                    "device": device,
                    "orientation_classify": options.get("use_doc_orientation_classify", False),
                    "doc_unwarping": options.get("use_doc_unwarping", False),
                    "textline_orientation": options.get("use_textline_orientation", False),
                }
                return OCR_ENGINE
            except TypeError as exc:
                # Older PaddleOCR installs may not support v3 model-name kwargs.
                last_error = exc
                continue
            except Exception as exc:
                last_error = exc
                continue

        raise RuntimeError(f"Could not initialize PaddleOCR accuracy-first engine: {last_error}")
    finally:
        importlib.util.find_spec = real_find_spec


def write_temp_images(product: dict) -> list[Path]:
    temp_dir = Path(tempfile.mkdtemp(prefix="gdss-product-"))
    paths = []
    for idx, image in enumerate(product.get("images", [])):
        data = image.get("data", "")
        if "," in data:
            data = data.split(",", 1)[1]
        suffix = Path(image.get("name", f"image-{idx}.jpg")).suffix or ".jpg"
        path = temp_dir / f"image-{idx}{suffix}"
        path.write_bytes(base64.b64decode(data))
        paths.append(path)
    return paths


def resize_images_for_local(image_paths: list[Path], max_side: int = 1900) -> list[Path]:
    try:
        from PIL import Image
    except Exception as exc:
        raise RuntimeError(f"Local resize requires Pillow. Import error: {exc}") from exc

    resized_paths = []
    for path in image_paths:
        set_extraction_status("resize", f"Resizing {path.name} for OCR.")
        try:
            with Image.open(path) as img:
                img = img.convert("RGB")
                w, h = img.size
                scale = min(1.0, max_side / max(w, h))
                if scale < 1.0:
                    new_size = (int(w * scale), int(h * scale))
                    img = img.resize(new_size, Image.Resampling.LANCZOS)

                resized_path = path.with_name(f"{path.stem}_resized{path.suffix or '.jpg'}")
                img.save(resized_path, quality=92, optimize=True)
                resized_paths.append(resized_path)
        except Exception as exc:
            raise RuntimeError(f"Image resize failed for {path.name}: {exc}") from exc
    return resized_paths


def run_paddle_ocr(image_paths: list[Path]) -> str:
    runtime = read_local_runtime()
    if runtime.get("profile") == "external":
        return run_external_paddle_ocr(image_paths, runtime.get("python", ""))

    set_extraction_status("ocr_model_load", "Loading PaddleOCR engine and OCR models.")
    ocr = get_ocr_engine()
    ocr_info = ""
    for idx, path in enumerate(image_paths):
        label = OCR_ENGINE_MODEL.get("ocr_version", "default")
        set_extraction_status(
            "ocr",
            f"Running {label} OCR on image {idx + 1} of {len(image_paths)}: {path.name}",
        )
        ocr_info = ocr_info + "\n" + f"Page {idx}" + "*" * 50 + "\n"
        try:
            result = ocr.predict(str(path))
        except Exception as exc:
            raise RuntimeError(
                "PaddleOCR PP-OCRv6 failed during prediction. This points to the installed "
                "PaddleOCR/PaddlePaddle runtime, not the product image. Repair the local "
                f"Paddle environment instead of downloading more OCR models. Details: {exc}"
            ) from exc
        for page in result:
            data = page.json if hasattr(page, "json") else page.to_json()
            if isinstance(data, str):
                data = json.loads(data)
            res = data.get("res", data)
            for text in res.get("rec_texts", []):
                ocr_info = ocr_info + str(text) + "\n"
    return ocr_info


def run_external_paddle_ocr(image_paths: list[Path], python_exe: str) -> str:
    if not python_exe or not Path(python_exe).exists():
        raise RuntimeError("External Python OCR runtime is selected, but the configured python.exe was not found.")

    set_extraction_status("ocr_external", f"Running PaddleOCR in external Python: {python_exe}")
    output_path = image_paths[0].parent / "external_ocr_result.json"
    script = r"""
import importlib.util
import json
import sys
from pathlib import Path

real_find_spec = importlib.util.find_spec
def find_spec_without_torch(name, *args, **kwargs):
    if name == "torch" or name.startswith("torch."):
        return None
    return real_find_spec(name, *args, **kwargs)
importlib.util.find_spec = find_spec_without_torch

import paddle
from paddleocr import PaddleOCR

out = Path(sys.argv[1])
image_paths = [Path(p) for p in sys.argv[2:]]
paddle.set_device("gpu:0")
ocr = PaddleOCR(
    lang="en",
    ocr_version="PP-OCRv6",
    text_detection_model_name="PP-OCRv6_medium_det",
    text_recognition_model_name="PP-OCRv6_medium_rec",
    use_doc_orientation_classify=False,
    use_doc_unwarping=False,
    use_textline_orientation=False,
)

pages = []
for idx, path in enumerate(image_paths):
    page_texts = []
    result = ocr.predict(str(path))
    for page in result:
        data = page.json if hasattr(page, "json") else page.to_json()
        if isinstance(data, str):
            data = json.loads(data)
        res = data.get("res", data)
        page_texts.extend(str(text) for text in res.get("rec_texts", []))
    pages.append({"index": idx, "name": path.name, "texts": page_texts})

out.write_text(json.dumps({"ok": True, "pages": pages}, ensure_ascii=False), encoding="utf-8")
"""
    command = [python_exe, "-c", script, str(output_path), *[str(path) for path in image_paths]]
    proc = subprocess.run(
        command,
        cwd=str(APP_DIR),
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        timeout=900,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    if proc.returncode != 0:
        raise RuntimeError(f"External PaddleOCR failed with exit code {proc.returncode}: {proc.stdout[-4000:]}")
    if not output_path.exists():
        raise RuntimeError(f"External PaddleOCR did not write result JSON. Output: {proc.stdout[-4000:]}")
    payload = json.loads(output_path.read_text(encoding="utf-8"))
    ocr_info = ""
    for page in payload.get("pages", []):
        ocr_info += "\n" + f"Page {page.get('index', 0)}" + "*" * 50 + "\n"
        for text in page.get("texts", []):
            ocr_info += str(text) + "\n"
    global OCR_ENGINE_MODEL
    OCR_ENGINE_MODEL = {
        "ocr_version": "PP-OCRv6",
        "text_detection_model_name": "PP-OCRv6_medium_det",
        "text_recognition_model_name": "PP-OCRv6_medium_rec",
        "device": "gpu:0",
        "runtime": "external-python",
        "python": python_exe,
    }
    return ocr_info


def run_barcode_reader(image_paths: list[Path]) -> str:
    try:
        from PIL import Image
        from pyzbar.pyzbar import decode
    except Exception:
        return ""

    candidates = []
    for path in image_paths:
        set_extraction_status("barcode_scan", f"Scanning barcode in {path.name}.")
        try:
            decoded = decode(Image.open(path))
        except Exception:
            decoded = []
        for item in decoded:
            candidate = item.data.decode("utf-8", errors="ignore")
            if candidate and candidate not in candidates:
                candidates.append(candidate)

    # Prefer a candidate with a valid GS1 check digit when an image contains
    # multiple machine-readable symbols (for example, a QR code and EAN-13).
    for candidate in candidates:
        if validate_barcode(candidate)["valid"]:
            return candidate
    return candidates[0] if candidates else ""


def local_pipeline_content(ocr_text: str, barcode: str) -> str:
    return ocr_text


def call_local_pipeline(
    product: dict,
    settings: dict,
    image_paths: list[Path] | None = None,
    barcode: str = "",
) -> tuple[str, dict]:
    image_paths = image_paths if image_paths is not None else write_temp_images(product)
    resize_enabled = bool(settings.get("localResize", True))
    if resize_enabled:
        max_side = int(settings.get("localResizeMaxSide") or 1900)
        image_paths = resize_images_for_local(image_paths, max_side=max_side)
    ocr_text = run_paddle_ocr(image_paths)
    if not ocr_text.strip():
        raise RuntimeError("PaddleOCR ran but returned no text for the selected images.")
    barcode = barcode or run_barcode_reader(image_paths)
    set_extraction_status("ollama_parse", "Sending OCR text to Ollama/local parser model.")
    content = local_pipeline_content(ocr_text, barcode)
    raw, meta = call_ollama_text(content, settings, LOCAL_PIPELINE_PROMPT)
    meta["provider"] = "local-pipeline"
    meta["ocr_text"] = ocr_text
    meta["barcode"] = barcode
    meta["ocr_model"] = OCR_ENGINE_MODEL
    return raw, meta


def call_gemini(product: dict, settings: dict) -> tuple[str, dict]:
    config = read_config()
    api_key = config.get("gemini_api_key") or settings.get("geminiApiKey") or os.environ.get("GEMINI_API_KEY", "")
    if not api_key:
        raise RuntimeError("Gemini API key missing")

    model = GEMINI_MODEL
    prompt = settings.get("prompt") or PROMPT
    parts = [{"text": prompt}]
    for image in product.get("images", []):
        data = image.get("data", "")
        mime = image.get("mime") or "image/jpeg"
        if "," in data:
            data = data.split(",", 1)[1]
        parts.append({"inline_data": {"mime_type": mime, "data": data}})

    payload = {
        "contents": [{"role": "user", "parts": parts}],
        "generationConfig": {
            "temperature": 0,
            "topP": 0.9,
            "maxOutputTokens": int(settings.get("numPredict") or 180),
            "responseMimeType": "application/json",
        },
    }
    url = (
        "https://generativelanguage.googleapis.com/v1beta/models/"
        f"{model}:generateContent?key={api_key}"
    )
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=data,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    retryable_statuses = {429, 500, 502, 503, 504}
    max_attempts = 1 + max(0, min(5, int(settings.get("apiRetries", 2))))
    result = None
    for attempt in range(1, max_attempts + 1):
        try:
            with urllib.request.urlopen(req, timeout=600) as response:
                result = json.loads(response.read().decode("utf-8"))
            break
        except urllib.error.HTTPError as exc:
            body = exc.read().decode("utf-8", errors="replace")
            if exc.code in retryable_statuses and attempt < max_attempts:
                retry_after = exc.headers.get("Retry-After", "") if exc.headers else ""
                try:
                    delay = max(0.0, min(30.0, float(retry_after)))
                except (TypeError, ValueError):
                    delay = min(8.0, 1.5 * (2 ** (attempt - 1)))
                time.sleep(delay)
                continue
            if exc.code in retryable_statuses:
                raise RuntimeError(
                    f"Gemini is temporarily busy or unavailable after {attempt} attempts "
                    f"(HTTP {exc.code}). Use Retry Product to try again."
                ) from exc
            try:
                api_message = json.loads(body).get("error", {}).get("message", "")
            except json.JSONDecodeError:
                api_message = ""
            raise RuntimeError(api_message or f"Gemini API request failed with HTTP {exc.code}.") from exc
        except (urllib.error.URLError, TimeoutError) as exc:
            if attempt < max_attempts:
                time.sleep(min(8.0, 1.5 * (2 ** (attempt - 1))))
                continue
            raise RuntimeError(
                f"Gemini could not be reached after {attempt} attempts. Use Retry Product to try again."
            ) from exc

    if result is None:
        raise RuntimeError("Gemini did not return a response.")
    candidates = result.get("candidates", [])
    parts = candidates[0].get("content", {}).get("parts", []) if candidates else []
    text = "".join(part.get("text", "") for part in parts)
    return text, {
        "provider": "gemini",
        "model": model,
        "attempts": attempt,
        "usage_metadata": result.get("usageMetadata", {}),
    }


def run_provider(provider: str, product: dict, settings: dict) -> dict:
    start = time.perf_counter()
    product_id = product.get("id", "")
    set_extraction_status("start", "Preparing product images.", product_id=product_id, mode=provider)
    image_paths = write_temp_images(product)
    set_extraction_status("temp_images", f"Wrote {len(image_paths)} temporary image(s).", product_id=product_id, mode=provider)
    set_extraction_status("barcode_scan", "Starting local barcode scanner.", product_id=product_id, mode=provider)
    scanner_barcode = run_barcode_reader(image_paths)
    try:
        if provider == "local":
            set_extraction_status(
                "local_pipeline",
                "Starting Local Pipeline: resize -> PaddleOCR -> Ollama parser.",
                product_id=product_id,
                mode=provider,
            )
            raw, meta = call_local_pipeline(product, settings, image_paths, scanner_barcode)
        elif provider == "api":
            set_extraction_status("api_call", "Calling Gemini API Vision.", product_id=product_id, mode=provider)
            raw, meta = call_gemini(product, settings)
        else:
            raise RuntimeError(f"Unknown provider: {provider}")
    finally:
        if image_paths:
            shutil.rmtree(image_paths[0].parent, ignore_errors=True)

    meta["barcode"] = scanner_barcode

    set_extraction_status("parse_json", "Parsing and normalizing model JSON output.", product_id=product_id, mode=provider)
    parsed = parse_jsonish(raw)
    record = normalize_record(parsed)
    model_barcode = record["BARCODE"]
    scanner_barcode = meta.get("barcode", "")
    barcode_validation = reconcile_barcodes(model_barcode, scanner_barcode)
    record["BARCODE"] = barcode_validation["barcode"]
    score, missing = confidence(record)
    result = {
        "ok": parsed is not None,
        "source": meta["provider"],
        "model": meta["model"],
        "latency_s": round(time.perf_counter() - start, 3),
        "confidence": round(score, 3),
        "missing": missing,
        "record": record,
        "raw": raw,
        "ocr_text": meta.get("ocr_text", ""),
        "ocr_model": meta.get("ocr_model", {}),
        "decoded_barcode": meta.get("barcode", ""),
        "barcode_validation": barcode_validation,
        "api_attempts": meta.get("attempts", 1),
        "usage_metadata": meta.get("usage_metadata", {}),
        "cost_estimate": gemini_cost_estimate(meta.get("usage_metadata", {}), meta.get("attempts", 1))
        if meta["provider"] == "gemini"
        else local_cost_estimate(),
    }
    if parsed is None:
        preview = raw.replace("\n", " ")[:240]
        result["error"] = f"Model returned invalid JSON. Preview: {preview}"
    set_extraction_status(
        "complete",
        f"Finished {product_id or 'product'} in {result['latency_s']}s.",
        running=False,
        product_id=product_id,
        mode=provider,
    )
    return result


def extract_product(product: dict, settings: dict) -> dict:
    mode = settings.get("mode") or "api"

    try:
        if mode == "local":
            return run_provider("local", product, settings)
        if mode == "api":
            return run_provider("api", product, settings)
        raise RuntimeError(f"Unknown mode: {mode}")
    except (urllib.error.HTTPError, urllib.error.URLError, TimeoutError, RuntimeError, Exception) as exc:
        detail = str(exc)
        if isinstance(exc, urllib.error.HTTPError):
            detail = exc.read().decode("utf-8", errors="replace")
        set_extraction_status(
            "failed",
            detail,
            running=False,
            product_id=product.get("id", ""),
            mode=mode,
        )
        record = normalize_record(None)
        return {
            "ok": False,
            "source": mode,
            "model": "",
            "latency_s": 0,
            "confidence": 0,
            "missing": IMPORTANT_KEYS,
            "record": record,
            "raw": "",
            "error": detail,
        }


def csv_from_results(results: list[dict]) -> str:
    buf = io.StringIO()
    fields = [
        "product_id",
        "source",
        "model",
        "confidence",
        "latency_s",
        "estimated_cost_usd",
        "input_tokens",
        "output_tokens",
    ] + SCHEMA_KEYS
    writer = csv.DictWriter(buf, fieldnames=fields)
    writer.writeheader()
    for result in results:
        record = normalize_central_record(result.get("record", {}))
        row = {
            "product_id": result.get("product_id", ""),
            "source": result.get("source", ""),
            "model": result.get("model", ""),
            "confidence": result.get("confidence", ""),
            "latency_s": result.get("latency_s", ""),
            "estimated_cost_usd": result.get("cost_estimate", {}).get("usd", ""),
            "input_tokens": result.get("cost_estimate", {}).get("input_tokens", ""),
            "output_tokens": result.get("cost_estimate", {}).get("output_tokens", ""),
        }
        row.update(record)
        if row.get("BARCODE"):
            row["BARCODE"] = f'="{row["BARCODE"]}"'
        writer.writerow(row)
    return buf.getvalue()


class AppHandler(BaseHTTPRequestHandler):
    def log_message(self, fmt: str, *args) -> None:
        print(f"{self.address_string()} - {fmt % args}")

    def do_GET(self) -> None:
        path = urlparse(self.path).path
        if path == "/":
            self.serve_file(PUBLIC_DIR / "index.html", "text/html; charset=utf-8")
            return
        if path == "/app.css":
            self.serve_file(PUBLIC_DIR / "app.css", "text/css; charset=utf-8")
            return
        if path == "/app.js":
            self.serve_file(PUBLIC_DIR / "app.js", "application/javascript; charset=utf-8")
            return
        if path == "/phone":
            self.serve_file(PUBLIC_DIR / "phone.html", "text/html; charset=utf-8")
            return
        if path == "/phone.css":
            self.serve_file(PUBLIC_DIR / "phone.css", "text/css; charset=utf-8")
            return
        if path == "/phone.js":
            self.serve_file(PUBLIC_DIR / "phone.js", "application/javascript; charset=utf-8")
            return
        if path.startswith("/assets/"):
            asset_path = (PUBLIC_DIR / path.lstrip("/")).resolve()
            try:
                asset_path.relative_to(PUBLIC_DIR.resolve())
            except ValueError:
                json_response(self, 404, {"error": "Not found"})
                return
            content_type = mimetypes.guess_type(asset_path.name)[0] or "application/octet-stream"
            self.serve_file(asset_path, content_type)
            return
        if path == "/api/health":
            init_db()
            json_response(
                self,
                200,
                {
                    "ok": True,
                    "app": "gdss-product-extractor",
                    "version": APP_VERSION,
                    "features": ["barcode-validation", "batch-grouping", "live-camera", "secure-phone"],
                },
            )
            return
        if path == "/api/phone-url":
            json_response(self, 200, secure_tunnel_status())
            return
        if path == "/api/config":
            config = read_config()
            key = config.get("gemini_api_key") or os.environ.get("GEMINI_API_KEY", "")
            json_response(
                self,
                200,
                {
                    "geminiConfigured": bool(key),
                    "geminiKeyMasked": masked_key(key),
                    "geminiModel": GEMINI_MODEL,
                },
            )
            return
        if path == "/api/local-status":
            json_response(self, 200, local_pipeline_status())
            return
        if path == "/api/extraction-status":
            json_response(self, 200, dict(EXTRACTION_STATUS))
            return
        if path == "/api/phone-qr":
            bytes_response(self, 200, qr_png(get_phone_url()), "image/png")
            return
        if path == "/api/records":
            params = urlparse(self.path).query
            q = ""
            if params:
                from urllib.parse import parse_qs

                q = parse_qs(params).get("q", [""])[0]
            json_response(self, 200, {"records": search_records(q)})
            return
        if path == "/api/phone-inbox":
            json_response(self, 200, {"products": PHONE_INBOX})
            return
        if path.startswith("/downloads/"):
            name = Path(path).name
            file_path = DOWNLOAD_DIR / name
            if not file_path.exists():
                json_response(self, 404, {"error": "Download not found"})
                return
            bytes_response(
                self,
                200,
                file_path.read_bytes(),
                "text/csv; charset=utf-8",
                filename=name,
            )
            return
        json_response(self, 404, {"error": "Not found"})

    def do_POST(self) -> None:
        path = urlparse(self.path).path
        length = int(self.headers.get("Content-Length", "0"))
        body = self.rfile.read(length)
        try:
            payload = json.loads(body.decode("utf-8"))
        except json.JSONDecodeError:
            json_response(self, 400, {"error": "Invalid JSON"})
            return

        if path == "/api/extract":
            settings = payload.get("settings", {})
            products = payload.get("products", [])
            results = []
            for product in products:
                result = extract_product(product, settings)
                result["product_id"] = product.get("id", "")
                result["image_names"] = [img.get("name", "") for img in product.get("images", [])]
                result["record"] = normalize_central_record(result.get("record", {}))
                result["duplicate_hints"] = duplicate_hints(result["record"])
                results.append(result)
            json_response(self, 200, {"results": results})
            return

        if path == "/api/phone-product":
            product = payload.get("product", {})
            if not product.get("images"):
                json_response(self, 400, {"error": "No images supplied"})
                return
            product["id"] = product.get("id") or f"PHONE-{int(time.time())}"
            product["received_at"] = time.strftime("%Y-%m-%d %H:%M:%S")
            PHONE_INBOX.append(product)
            json_response(self, 200, {"ok": True, "queued": len(PHONE_INBOX), "product": product})
            return

        if path == "/api/config":
            api_key = (payload.get("geminiApiKey") or "").strip()
            if not api_key:
                json_response(self, 400, {"error": "Gemini API key is required"})
                return
            config = read_config()
            config["gemini_api_key"] = api_key
            write_config(config)
            json_response(
                self,
                200,
                {
                    "ok": True,
                    "geminiConfigured": True,
                    "geminiKeyMasked": masked_key(api_key),
                    "geminiModel": GEMINI_MODEL,
                },
            )
            return

        if path == "/api/setup-local":
            profile = str(payload.get("profile") or "cpu").lower()
            external_python = str(payload.get("externalPython") or "")
            json_response(self, 200, start_local_setup(profile, external_python))
            return

        if path == "/api/start-secure-phone":
            result = start_secure_tunnel()
            json_response(self, 200 if result.get("ok") else 503, result)
            return

        if path == "/api/validate-barcode":
            validation = validate_barcode(payload.get("barcode", ""))
            json_response(self, 200, {"ok": True, "validation": validation})
            return

        if path == "/api/clear-phone-inbox":
            count = len(PHONE_INBOX)
            PHONE_INBOX.clear()
            json_response(self, 200, {"ok": True, "cleared": count})
            return

        if path == "/api/save-records":
            results = payload.get("results", [])
            counts = save_records(results)
            json_response(self, 200, {"ok": True, **counts, "records": search_records("")})
            return

        if path == "/api/clear-records":
            count = clear_records()
            json_response(self, 200, {"ok": True, "deleted": count})
            return

        if path == "/api/update-record":
            try:
                record_id = int(payload.get("id") or 0)
            except (TypeError, ValueError):
                record_id = 0
            if record_id <= 0:
                json_response(self, 400, {"error": "Saved IMDB record id is required."})
                return
            try:
                record = update_record(record_id, payload.get("record", {}))
            except KeyError as exc:
                json_response(self, 404, {"error": str(exc)})
                return
            except ValueError as exc:
                json_response(self, 409, {"error": str(exc)})
                return
            json_response(self, 200, {"ok": True, "record": record})
            return

        if path == "/api/delete-record":
            try:
                record_id = int(payload.get("id") or 0)
            except (TypeError, ValueError):
                record_id = 0
            if record_id <= 0:
                json_response(self, 400, {"error": "Saved IMDB record id is required."})
                return
            deleted = delete_record(record_id)
            if not deleted:
                json_response(self, 404, {"error": "Saved IMDB record not found."})
                return
            json_response(self, 200, {"ok": True, "deleted": 1})
            return

        if path == "/api/export-csv":
            results = payload.get("results", [])
            export_dir = Path(payload.get("exportDir") or DOWNLOAD_DIR)
            export_dir.mkdir(parents=True, exist_ok=True)
            filename = f"gdss-results-{time.strftime('%Y%m%d-%H%M%S')}.csv"
            file_path = export_dir / filename
            csv_text = csv_from_results(results)
            file_path.write_text(csv_text, encoding="utf-8", newline="")
            public_url = f"/downloads/{filename}" if export_dir.resolve() == DOWNLOAD_DIR.resolve() else ""
            json_response(
                self,
                200,
                {
                    "ok": True,
                    "filename": filename,
                    "url": public_url,
                    "path": str(file_path),
                    "csv": csv_text,
                },
            )
            return

        json_response(self, 404, {"error": "Not found"})

    def serve_file(self, path: Path, content_type: str) -> None:
        if not path.exists():
            json_response(self, 404, {"error": "Not found"})
            return
        body = path.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


class PhoneGatewayHandler(AppHandler):
    """Restricted origin exposed by the HTTPS tunnel."""

    PUBLIC_GET_PATHS = {"/phone", "/phone.css", "/phone.js", "/api/health"}

    def do_GET(self) -> None:
        path = urlparse(self.path).path
        if path not in self.PUBLIC_GET_PATHS and not path.startswith("/assets/"):
            json_response(self, 404, {"error": "Not found"})
            return
        super().do_GET()

    def do_POST(self) -> None:
        if urlparse(self.path).path != "/api/phone-product":
            json_response(self, 404, {"error": "Not found"})
            return
        super().do_POST()


def main() -> int:
    host = os.environ.get("GDSS_HOST", "0.0.0.0")
    port = int(os.environ.get("GDSS_PORT", "8765"))
    init_db()
    gateway = ThreadingHTTPServer(("127.0.0.1", phone_gateway_port()), PhoneGatewayHandler)
    threading.Thread(target=gateway.serve_forever, name="gdss-phone-gateway", daemon=True).start()
    server = ThreadingHTTPServer((host, port), AppHandler)
    lan_ip = get_lan_ip()
    print(f"GDSS Extractor running at http://127.0.0.1:{port}")
    print(f"Phone intake page: http://{lan_ip}:{port}/phone")
    print(f"Restricted phone gateway: http://127.0.0.1:{phone_gateway_port()}")
    print("Press Ctrl+C to stop.")
    try:
        server.serve_forever()
    finally:
        gateway.shutdown()
        if SECURE_TUNNEL_PROCESS is not None and SECURE_TUNNEL_PROCESS.poll() is None:
            SECURE_TUNNEL_PROCESS.terminate()
    return 0


def get_lan_ip() -> str:
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
            sock.connect(("8.8.8.8", 80))
            return sock.getsockname()[0]
    except Exception:
        return "localhost"


def qr_png(text: str) -> bytes:
    try:
        import cv2
        import numpy as np

        params = cv2.QRCodeEncoder_Params()
        params.correction_level = cv2.QRCodeEncoder_CORRECT_LEVEL_M
        encoder = cv2.QRCodeEncoder_create(params)
        img = encoder.encode(text)
        img = cv2.copyMakeBorder(img, 4, 4, 4, 4, cv2.BORDER_CONSTANT, value=255)
        img = cv2.resize(img, None, fx=10, fy=10, interpolation=cv2.INTER_NEAREST)
        ok, encoded = cv2.imencode(".png", img)
        if not ok:
            raise RuntimeError("OpenCV failed to encode QR PNG")
        return encoded.tobytes()
    except Exception as exc:
        raise RuntimeError(f"QR generation failed: {exc}") from exc


def qr_svg(text: str) -> str:
    matrix = make_qr_matrix_v3_l(text.encode("utf-8"))
    scale = 8
    quiet = 4
    size = len(matrix)
    full = (size + quiet * 2) * scale
    rects = []
    for y, row in enumerate(matrix):
        for x, dark in enumerate(row):
            if dark:
                rects.append(
                    f'<rect x="{(x + quiet) * scale}" y="{(y + quiet) * scale}" width="{scale}" height="{scale}"/>'
                )
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {full} {full}" '
        f'width="{full}" height="{full}" role="img" aria-label="Phone capture QR code">'
        f'<rect width="100%" height="100%" fill="#fff"/>'
        f'<g fill="#111827">{"".join(rects)}</g></svg>'
    )


def make_qr_matrix_v3_l(data: bytes) -> list[list[bool]]:
    # Version 3, error correction L: 29x29 modules, 55 data codewords, 15 ECC codewords.
    if len(data) > 53:
        raise ValueError("Phone URL is too long for built-in QR encoder")
    version = 3
    size = 17 + 4 * version
    matrix: list[list[bool | None]] = [[None for _ in range(size)] for _ in range(size)]
    reserved = [[False for _ in range(size)] for _ in range(size)]

    def set_module(x: int, y: int, dark: bool, reserve: bool = True) -> None:
        if 0 <= x < size and 0 <= y < size:
            matrix[y][x] = dark
            if reserve:
                reserved[y][x] = True

    def finder(x0: int, y0: int) -> None:
        for y in range(-1, 8):
            for x in range(-1, 8):
                xx, yy = x0 + x, y0 + y
                if 0 <= xx < size and 0 <= yy < size:
                    dark = 0 <= x <= 6 and 0 <= y <= 6 and (
                        x in {0, 6} or y in {0, 6} or (2 <= x <= 4 and 2 <= y <= 4)
                    )
                    set_module(xx, yy, dark)

    finder(0, 0)
    finder(size - 7, 0)
    finder(0, size - 7)

    for i in range(8, size - 8):
        set_module(i, 6, i % 2 == 0)
        set_module(6, i, i % 2 == 0)

    # Version 3 alignment pattern center.
    for y in range(-2, 3):
        for x in range(-2, 3):
            dark = max(abs(x), abs(y)) in {0, 2}
            set_module(22 + x, 22 + y, dark)

    set_module(8, size - 8, True)
    reserve_format_modules(matrix, reserved)

    bits = []
    bits += [0, 1, 0, 0]  # byte mode
    bits += [(len(data) >> i) & 1 for i in range(7, -1, -1)]
    for byte in data:
        bits += [(byte >> i) & 1 for i in range(7, -1, -1)]

    capacity_bits = 55 * 8
    bits += [0] * min(4, capacity_bits - len(bits))
    while len(bits) % 8:
        bits.append(0)
    codewords = [sum(bits[i + j] << (7 - j) for j in range(8)) for i in range(0, len(bits), 8)]
    pad = [0xEC, 0x11]
    while len(codewords) < 55:
        codewords.append(pad[len(codewords) % 2])

    all_codewords = codewords + reed_solomon_ecc(codewords, 15)
    data_bits = [(byte >> i) & 1 for byte in all_codewords for i in range(7, -1, -1)]

    bit_idx = 0
    upward = True
    x = size - 1
    while x > 0:
        if x == 6:
            x -= 1
        rows = range(size - 1, -1, -1) if upward else range(size)
        for y in rows:
            for dx in [0, 1]:
                xx = x - dx
                if reserved[y][xx]:
                    continue
                bit = data_bits[bit_idx] if bit_idx < len(data_bits) else 0
                dark = bool(bit)
                if (xx + y) % 2 == 0:  # mask 0
                    dark = not dark
                set_module(xx, y, dark, reserve=False)
                bit_idx += 1
        upward = not upward
        x -= 2

    # Reserve unset modules as white.
    for y in range(size):
        for x in range(size):
            if matrix[y][x] is None:
                matrix[y][x] = False

    place_format_bits(matrix, reserved, ecl=1, mask=0)
    return [[bool(cell) for cell in row] for row in matrix]


def reserve_format_modules(matrix: list[list[bool | None]], reserved: list[list[bool]]) -> None:
    size = len(matrix)
    positions_a = [
        (8, 0), (8, 1), (8, 2), (8, 3), (8, 4), (8, 5), (8, 7), (8, 8),
        (7, 8), (5, 8), (4, 8), (3, 8), (2, 8), (1, 8), (0, 8),
    ]
    positions_b = [
        (size - 1, 8), (size - 2, 8), (size - 3, 8), (size - 4, 8), (size - 5, 8),
        (size - 6, 8), (size - 7, 8), (8, size - 8), (8, size - 7), (8, size - 6),
        (8, size - 5), (8, size - 4), (8, size - 3), (8, size - 2), (8, size - 1),
    ]
    for x, y in positions_a + positions_b:
        matrix[y][x] = False
        reserved[y][x] = True


def reed_solomon_ecc(data: list[int], degree: int) -> list[int]:
    gen = [1]
    for i in range(degree):
        gen = poly_mul(gen, [1, gf_pow(2, i)])
    ecc = [0] * degree
    for byte in data:
        factor = byte ^ ecc.pop(0)
        ecc.append(0)
        for i, coef in enumerate(gen[1:]):
            ecc[i] ^= gf_mul(coef, factor)
    return ecc


def poly_mul(a: list[int], b: list[int]) -> list[int]:
    out = [0] * (len(a) + len(b) - 1)
    for i, x in enumerate(a):
        for j, y in enumerate(b):
            out[i + j] ^= gf_mul(x, y)
    return out


def gf_mul(x: int, y: int) -> int:
    z = 0
    while y:
        if y & 1:
            z ^= x
        x <<= 1
        if x & 0x100:
            x ^= 0x11D
        y >>= 1
    return z


def gf_pow(x: int, power: int) -> int:
    result = 1
    for _ in range(power):
        result = gf_mul(result, x)
    return result


def place_format_bits(matrix: list[list[bool | None]], reserved: list[list[bool]], ecl: int, mask: int) -> None:
    size = len(matrix)
    data = (ecl << 3) | mask
    rem = data << 10
    for i in range(14, 9, -1):
        if (rem >> i) & 1:
            rem ^= 0x537 << (i - 10)
    bits = ((data << 10) | rem) ^ 0x5412

    positions_a = [
        (8, 0), (8, 1), (8, 2), (8, 3), (8, 4), (8, 5), (8, 7), (8, 8),
        (7, 8), (5, 8), (4, 8), (3, 8), (2, 8), (1, 8), (0, 8),
    ]
    positions_b = [
        (size - 1, 8), (size - 2, 8), (size - 3, 8), (size - 4, 8), (size - 5, 8),
        (size - 6, 8), (size - 7, 8), (8, size - 8), (8, size - 7), (8, size - 6),
        (8, size - 5), (8, size - 4), (8, size - 3), (8, size - 2), (8, size - 1),
    ]
    for i in range(15):
        bit = bool((bits >> i) & 1)
        for x, y in [positions_a[i], positions_b[i]]:
            matrix[y][x] = bit
            reserved[y][x] = True


if __name__ == "__main__":
    raise SystemExit(main())
