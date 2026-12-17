"""Signed calls to the saleor-iran-sms app. The body may hold a login code: it is never logged."""

import hashlib
import hmac
import json
import time

import requests

# The app may try the main panel and then the backup, each for up to 8 seconds.
TIMEOUT_SECONDS = 20


def signature_header(secret: str, body: str, at_seconds: int) -> str:
    """t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<body>")>, as the app expects."""
    mac = hmac.new(secret.encode(), f"{at_seconds}.{body}".encode(), hashlib.sha256).hexdigest()
    return f"t={at_seconds},v1={mac}"


def call(app_url: str, secret: str, path: str, body: dict) -> dict | None:
    """The app's answer, or None when it could not be reached or answered with an error."""
    text = json.dumps(body, ensure_ascii=False, separators=(",", ":"))
    try:
        response = requests.post(
            app_url.rstrip("/") + path,
            data=text.encode(),
            headers={
                "Content-Type": "application/json",
                "X-Sms-Login-Signature": signature_header(secret, text, int(time.time())),
            },
            timeout=TIMEOUT_SECONDS,
            allow_redirects=False,
        )
    except requests.RequestException:
        return None
    if response.status_code != 200:
        return None
    try:
        answer = response.json()
    except ValueError:
        return None
    return answer if isinstance(answer, dict) else None
