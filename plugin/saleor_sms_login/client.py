"""Signed calls to the saleor-iran-sms app. The body may hold a login code: it is never logged."""

import hashlib
import hmac
import json
import time

import requests

# The app may try the main panel and then the backup, each for up to 8 seconds.
TIMEOUT_SECONDS = 20
HEADER = "X-Sms-Login-Signature"


def _mac(secret: str, message: bytes) -> str:
    return hmac.new(secret.encode(), message, hashlib.sha256).hexdigest()


def signature_header(secret: str, route: str, body: str, at_seconds: int) -> str:
    """t=<unix seconds>,v2=<hex HMAC-SHA256(secret, "<t>.<route>.<body>")>, as the app expects."""
    return f"t={at_seconds},v2={_mac(secret, f'{at_seconds}.{route}.{body}'.encode())}"


def _answer_is_signed(secret: str, request_mac: str, response) -> bool:
    """The app signs each answer with HMAC-SHA256(secret, "answer.<request MAC>.<answer body>")."""
    expected = "v2=" + _mac(secret, b"answer." + request_mac.encode() + b"." + response.content)
    return hmac.compare_digest(expected, response.headers.get(HEADER) or "")


def call(app_url: str, secret: str, path: str, body: dict) -> dict | None:
    """The app's answer, or None when it could not be reached, answered with an error, or did not sign it."""
    text = json.dumps(body, ensure_ascii=False, separators=(",", ":"))
    header = signature_header(secret, path.rstrip("/").rsplit("/", 1)[-1], text, int(time.time()))
    try:
        response = requests.post(
            app_url.rstrip("/") + path,
            data=text.encode(),
            headers={"Content-Type": "application/json", HEADER: header},
            timeout=TIMEOUT_SECONDS,
            allow_redirects=False,
        )
    except requests.RequestException:
        return None
    if response.status_code != 200 or not _answer_is_signed(secret, header.split("v2=", 1)[1], response):
        return None
    try:
        answer = response.json()
    except ValueError:
        return None
    return answer if isinstance(answer, dict) else None
