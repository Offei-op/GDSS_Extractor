import unittest
import io
import json
import urllib.error
from unittest.mock import patch

from server import call_gemini, reconcile_barcodes, run_provider, validate_barcode


class FakeResponse:
    def __init__(self, payload):
        self.body = json.dumps(payload).encode("utf-8")

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False

    def read(self):
        return self.body


def busy_error():
    body = json.dumps({"error": {"code": 503, "message": "High demand"}}).encode("utf-8")
    return urllib.error.HTTPError("https://example.test", 503, "Unavailable", {}, io.BytesIO(body))


class BarcodeValidationTests(unittest.TestCase):
    def test_valid_gtin_formats(self):
        samples = {
            "96385074": "GTIN-8",
            "036000291452": "UPC-A / GTIN-12",
            "4006381333931": "EAN-13 / GTIN-13",
            "10012345000017": "GTIN-14",
        }
        for barcode, symbology in samples.items():
            with self.subTest(barcode=barcode):
                result = validate_barcode(barcode)
                self.assertTrue(result["valid"])
                self.assertEqual(result["symbology"], symbology)

    def test_invalid_checksum_reports_expected_digit(self):
        result = validate_barcode("4006381333932")
        self.assertFalse(result["valid"])
        self.assertEqual(result["status"], "invalid_checksum")
        self.assertEqual(result["expected_check_digit"], "1")

    def test_invalid_length(self):
        result = validate_barcode("12345")
        self.assertEqual(result["status"], "invalid_length")

    def test_valid_scanner_value_wins_and_conflict_is_flagged(self):
        result = reconcile_barcodes("4006381333931", "036000291452")
        self.assertEqual(result["barcode"], "036000291452")
        self.assertEqual(result["source"], "scanner")
        self.assertTrue(result["conflict"])

    def test_valid_model_value_beats_invalid_scanner_value(self):
        result = reconcile_barcodes("4006381333931", "036000291453")
        self.assertEqual(result["barcode"], "4006381333931")
        self.assertEqual(result["source"], "model")
        self.assertTrue(result["conflict"])

    @patch("server.call_gemini")
    @patch("server.run_barcode_reader")
    def test_api_mode_uses_local_scanner_result(self, scan, gemini):
        scan.return_value = "036000291452"
        gemini.return_value = (
            '{"BARCODE":"4006381333931","BRAND":"TEST","TYPE":"SOAP",'
            '"WEIGHT":"100G","PACKAGING_TYPE":"BOX"}',
            {"provider": "gemini", "model": "test-model"},
        )

        result = run_provider("api", {"images": []}, {})

        self.assertEqual(result["record"]["BARCODE"], "036000291452")
        self.assertEqual(result["barcode_validation"]["source"], "scanner")
        self.assertTrue(result["barcode_validation"]["conflict"])

    @patch("server.time.sleep")
    @patch("server.read_config", return_value={"gemini_api_key": "test-key"})
    @patch("server.urllib.request.urlopen")
    def test_gemini_retries_temporary_unavailable_response(self, urlopen, _config, sleep):
        urlopen.side_effect = [
            busy_error(),
            FakeResponse({"candidates": [{"content": {"parts": [{"text": '{"BARCODE":""}'}]}}]}),
        ]

        raw, meta = call_gemini({"images": []}, {"apiRetries": 2})

        self.assertEqual(raw, '{"BARCODE":""}')
        self.assertEqual(meta["attempts"], 2)
        sleep.assert_called_once()

    @patch("server.time.sleep")
    @patch("server.read_config", return_value={"gemini_api_key": "test-key"})
    @patch("server.urllib.request.urlopen")
    def test_gemini_returns_friendly_error_after_retries(self, urlopen, _config, _sleep):
        urlopen.side_effect = [busy_error(), busy_error(), busy_error()]

        with self.assertRaisesRegex(RuntimeError, "temporarily busy.*3 attempts"):
            call_gemini({"images": []}, {"apiRetries": 2})


if __name__ == "__main__":
    unittest.main()
