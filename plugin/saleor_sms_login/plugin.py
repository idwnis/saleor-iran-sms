"""
A Saleor plugin for signing shoppers in with a mobile number and a code sent by SMS.

The frontend calls Saleor's own mutations:
  externalAuthenticationUrl(pluginId: "idwnis.sms-login", input: "{\"mobile\": \"0912…\"}")
    → authenticationData: {"status": "sent", "resendSeconds": 60} | {"status": "wait", "seconds": 40} | …
  externalObtainAccessTokens(pluginId: "idwnis.sms-login", input: "{\"mobile\": \"0912…\", \"code\": \"12345\"}")
    → token, refreshToken, csrfToken, user — ordinary Saleor tokens; refresh them with tokenRefresh.

The saleor-iran-sms app makes, sends and checks the codes and applies every limit. This plugin passes the
request on, signed with a secret shared with the app, then finds or creates the customer.
"""

import logging

from django.contrib.auth.hashers import make_password
from django.core.exceptions import ValidationError
from django.db import transaction

from saleor.account.error_codes import AccountErrorCode
from saleor.account.models import User
from saleor.account.search import update_user_search_vector
from saleor.account.utils import get_default_customer_type, send_user_event
from saleor.core.jwt import create_access_token, create_refresh_token
from saleor.graphql.account.mutations.authentication.utils import _get_new_csrf_token
from saleor.plugins.base_plugin import BasePlugin, ConfigurationTypeField, ExternalAccessTokens

from . import client

logger = logging.getLogger(__name__)

PLUGIN_ID = "idwnis.sms-login"
SEND_FIELDS = ("status", "seconds", "resendSeconds")
MESSAGES = {
    "wrong": "کد درست نیست.",
    "expired": "کد منقضی شده است. کد تازه بگیرید.",
    "invalid_mobile": "شماره موبایل درست نیست.",
    "disabled": "ورود با پیامک خاموش است.",
}
UNAVAILABLE = "ورود با پیامک در دسترس نیست."


def _make_searchable(user: User) -> None:
    """Saleor's own mutations do this. Without it the staff cannot find the customer in the dashboard."""
    if user.search_vector is None:
        update_user_search_vector(user)


def _refuse(message: str, code: AccountErrorCode = AccountErrorCode.INVALID):
    raise ValidationError({"code": ValidationError(message, code=code.value)})


class SmsLoginPlugin(BasePlugin):
    PLUGIN_ID = PLUGIN_ID
    PLUGIN_NAME = "ورود با پیامک (SMS login)"
    PLUGIN_DESCRIPTION = "Shoppers sign in with their mobile number and a code sent by the saleor-iran-sms app."
    CONFIGURATION_PER_CHANNEL = False
    DEFAULT_ACTIVE = False
    DEFAULT_CONFIGURATION = [
        {"name": "app_url", "value": ""},
        {"name": "shared_secret", "value": ""},
        {"name": "email_domain", "value": "sms-login.invalid"},
        {"name": "trusted_proxy_count", "value": "0"},
    ]
    CONFIG_STRUCTURE = {
        "app_url": {
            "type": ConfigurationTypeField.STRING,
            "label": "App address",
            "help_text": "Where Saleor reaches the saleor-iran-sms app, e.g. https://sms.shop.ir",
        },
        "shared_secret": {
            "type": ConfigurationTypeField.SECRET,
            "label": "Shared secret",
            "help_text": "Made on the app's «ورود با پیامک» tab.",
        },
        "email_domain": {
            "type": ConfigurationTypeField.STRING,
            "label": "Email domain for new customers",
            "help_text": "New customers get m09xxxxxxxxx@this-domain. Keep a domain that receives no mail.",
        },
        "trusted_proxy_count": {
            "type": ConfigurationTypeField.STRING,
            "label": "Trusted proxies",
            "help_text": (
                "How many proxies in front of Saleor add to X-Forwarded-For. 0 uses the connection's address. "
                "Never more than really exist: the header can be faked."
            ),
        },
    }

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        config = {item["name"]: item["value"] for item in self.configuration}
        self.app_url = (config.get("app_url") or "").strip()
        self.shared_secret = config.get("shared_secret") or ""
        self.email_domain = (config.get("email_domain") or "sms-login.invalid").strip().lstrip("@")
        try:
            self.trusted_proxy_count = max(0, int(config.get("trusted_proxy_count") or 0))
        except ValueError:
            self.trusted_proxy_count = 0

    def _client_ip(self, request) -> str:
        meta = getattr(request, "META", {})
        remote = meta.get("REMOTE_ADDR") or "unknown"
        if not self.trusted_proxy_count:
            return remote
        hops = [hop.strip() for hop in meta.get("HTTP_X_FORWARDED_FOR", "").split(",") if hop.strip()]
        # Each trusted proxy appends the address it saw; the one before them is the shopper.
        return hops[-self.trusted_proxy_count] if len(hops) >= self.trusted_proxy_count else remote

    def _ask(self, path: str, body: dict) -> dict | None:
        if not self.app_url or not self.shared_secret:
            logger.warning("SMS login: the app address or the shared secret is missing.")
            return None
        return client.call(self.app_url, self.shared_secret, path, body)

    def external_authentication_url(self, data: dict, request, previous_value) -> dict:
        if not self.active:
            return previous_value
        answer = self._ask("/api/login/send", {"mobile": str(data.get("mobile", "")), "ip": self._client_ip(request)})
        if answer is None:
            return {"status": "failed"}
        return {key: answer[key] for key in SEND_FIELDS if key in answer}

    def external_obtain_access_tokens(self, data: dict, request, previous_value) -> ExternalAccessTokens:
        if not self.active:
            return previous_value
        answer = self._ask(
            "/api/login/check",
            {"mobile": str(data.get("mobile", "")), "code": str(data.get("code", "")), "ip": self._client_ip(request)},
        )
        if answer is None:
            _refuse(UNAVAILABLE)
        if answer.get("status") != "ok" or not answer.get("mobile"):
            message = MESSAGES.get(answer.get("status"), UNAVAILABLE)
            if answer.get("status") == "wrong" and isinstance(answer.get("triesLeft"), int):
                message = f"{message} ({answer['triesLeft']})"
            _refuse(message)
        user, created = self._customer(answer["mobile"])
        send_user_event(user, created, False)
        csrf_token = _get_new_csrf_token()
        return ExternalAccessTokens(
            token=create_access_token(user),
            refresh_token=create_refresh_token(user, {"csrfToken": csrf_token}),
            csrf_token=csrf_token,
            user=user,
        )

    def _customer(self, mobile: str) -> tuple[User, bool]:
        """The one account whose private metadata holds this number, or a new customer."""
        with transaction.atomic():
            # Containment (@>) is served by Saleor's GIN index on private_metadata; a key lookup would read every row.
            matches = list(User.objects.select_for_update().filter(private_metadata__contains={"mobile": mobile})[:2])
            if len(matches) > 1:
                logger.warning("SMS login refused: more than one account has the same mobile number.")
                _refuse(UNAVAILABLE, AccountErrorCode.INVALID_CREDENTIALS)
            if matches:
                user = matches[0]
                if user.is_staff:
                    _refuse(UNAVAILABLE, AccountErrorCode.INVALID_CREDENTIALS)
                if not user.is_active:
                    _refuse("حساب شما غیرفعال است.", AccountErrorCode.INACTIVE)
                _make_searchable(user)
                return user, False
            email = f"m{mobile}@{self.email_domain}"
            user, created = User.objects.get_or_create(
                email=email,
                defaults={
                    "is_active": True,
                    "is_confirmed": True,
                    "password": make_password(None),
                    "private_metadata": {"mobile": mobile},
                    "customer_type": get_default_customer_type(),
                },
            )
            if not created:
                # The placeholder address exists but lost its number. Give it back only to an account this plugin
                # made: one with a password may have been registered by someone else to catch this number.
                if user.is_staff or not user.is_active or user.has_usable_password():
                    logger.warning("SMS login refused: the placeholder address belongs to an account with a password.")
                    _refuse(UNAVAILABLE, AccountErrorCode.INVALID_CREDENTIALS)
                user.store_value_in_private_metadata({"mobile": mobile})
                user.is_confirmed = True
                user.save(update_fields=["private_metadata", "is_confirmed", "updated_at"])
            _make_searchable(user)
            return user, created
