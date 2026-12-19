"""Run inside the Saleor container: python -m pytest -p conftest -n0 /plugins/saleor-sms-login/tests"""

import hashlib
import hmac
import json

import pytest
from django.core.exceptions import ValidationError
from django.db import connection
from django.test import RequestFactory
from django.test.utils import CaptureQueriesContext

from saleor.account.models import User
from saleor.core.jwt import JWT_REFRESH_TYPE, jwt_decode
from saleor.core.search import prefix_search

from saleor_sms_login import client
from saleor_sms_login.plugin import SmsLoginPlugin

SECRET = "shared-secret-for-tests-0123456789abcdef"


def make_plugin(**config):
    values = {
        "app_url": "http://sms.local",
        "shared_secret": SECRET,
        "email_domain": "sms-login.invalid",
        "trusted_proxy_count": "0",
        **config,
    }
    return SmsLoginPlugin(configuration=[{"name": k, "value": v} for k, v in values.items()], active=True)


def request(remote="5.6.7.8", forwarded=None):
    meta = {"REMOTE_ADDR": remote}
    if forwarded:
        meta["HTTP_X_FORWARDED_FOR"] = forwarded
    return RequestFactory().post("/graphql/", **meta)


@pytest.fixture
def app_answers(monkeypatch):
    """Replaces the call to the SMS app; records what was asked."""
    asked = []
    answers = {}

    def fake_call(app_url, secret, path, body):
        asked.append({"app_url": app_url, "secret": secret, "path": path, "body": body})
        return answers[path]

    monkeypatch.setattr(client, "call", fake_call)
    return asked, answers


def test_asking_for_a_code_passes_the_mobile_and_the_shoppers_address(app_answers):
    asked, answers = app_answers
    answers["/api/login/send"] = {"status": "sent", "resendSeconds": 60}
    result = make_plugin().external_authentication_url({"mobile": "۰۹۱۲۱۲۳۴۵۶۷"}, request(), {})
    assert result == {"status": "sent", "resendSeconds": 60}
    assert asked[0]["path"] == "/api/login/send"
    assert asked[0]["body"] == {"mobile": "۰۹۱۲۱۲۳۴۵۶۷", "ip": "5.6.7.8"}


def test_only_known_fields_of_the_apps_answer_reach_the_shopper(app_answers):
    _, answers = app_answers
    answers["/api/login/send"] = {"status": "wait", "seconds": 40, "extra": "x"}
    assert make_plugin().external_authentication_url({"mobile": "09121234567"}, request(), {}) == {
        "status": "wait",
        "seconds": 40,
    }


def test_the_forwarded_address_is_used_only_behind_a_trusted_proxy(app_answers):
    asked, answers = app_answers
    answers["/api/login/send"] = {"status": "sent", "resendSeconds": 60}
    forwarded = "1.1.1.1, 2.2.2.2"
    make_plugin().external_authentication_url({"mobile": "09121234567"}, request("10.0.0.5", forwarded), {})
    assert asked[-1]["body"]["ip"] == "10.0.0.5"
    make_plugin(trusted_proxy_count="1").external_authentication_url(
        {"mobile": "09121234567"}, request("10.0.0.5", forwarded), {}
    )
    assert asked[-1]["body"]["ip"] == "2.2.2.2"


@pytest.mark.django_db
def test_a_new_number_becomes_a_customer_with_a_placeholder_email(app_answers):
    _, answers = app_answers
    answers["/api/login/check"] = {"status": "ok", "mobile": "09121234567"}
    tokens = make_plugin().external_obtain_access_tokens(
        {"mobile": "09121234567", "code": "12345"}, request(), None
    )
    user = User.objects.get(email="m09121234567@sms-login.invalid")
    assert tokens.user == user
    assert user.private_metadata == {"mobile": "09121234567"}
    assert user.is_active and user.is_confirmed and not user.is_staff
    assert not user.has_usable_password()
    assert jwt_decode(tokens.token)["email"] == user.email
    refresh = jwt_decode(tokens.refresh_token)
    assert refresh["type"] == JWT_REFRESH_TYPE
    assert refresh["csrfToken"] == tokens.csrf_token


@pytest.mark.django_db
def test_the_same_number_signs_in_to_the_same_customer(app_answers):
    _, answers = app_answers
    answers["/api/login/check"] = {"status": "ok", "mobile": "09121234567"}
    plugin = make_plugin()
    first = plugin.external_obtain_access_tokens({"mobile": "09121234567", "code": "1"}, request(), None)
    second = plugin.external_obtain_access_tokens({"mobile": "09121234567", "code": "2"}, request(), None)
    assert first.user.pk == second.user.pk
    assert User.objects.filter(private_metadata__mobile="09121234567").count() == 1


@pytest.mark.django_db
def test_the_staff_can_find_the_customer(app_answers):
    _, answers = app_answers
    answers["/api/login/check"] = {"status": "ok", "mobile": "09121234567"}
    plugin = make_plugin()
    user = plugin.external_obtain_access_tokens({"mobile": "09121234567", "code": "1"}, request(), None).user
    assert list(prefix_search(User.objects.all(), "m0912123")) == [user]
    # Customers of version 0.1.0 get it with their next sign-in.
    User.objects.update(search_vector=None)
    plugin.external_obtain_access_tokens({"mobile": "09121234567", "code": "2"}, request(), None)
    assert list(prefix_search(User.objects.all(), "m09121234567")) == [user]


@pytest.mark.django_db
def test_a_number_on_its_public_metadata_does_not_count(app_answers):
    _, answers = app_answers
    answers["/api/login/check"] = {"status": "ok", "mobile": "09121234567"}
    claimer = User.objects.create(email="claimer@example.com", metadata={"mobile": "09121234567"})
    tokens = make_plugin().external_obtain_access_tokens({"mobile": "09121234567", "code": "1"}, request(), None)
    assert tokens.user.pk != claimer.pk


@pytest.mark.django_db
def test_a_staff_account_never_signs_in_by_sms(app_answers):
    _, answers = app_answers
    answers["/api/login/check"] = {"status": "ok", "mobile": "09121234567"}
    User.objects.create(email="staff@example.com", is_staff=True, private_metadata={"mobile": "09121234567"})
    with pytest.raises(ValidationError):
        make_plugin().external_obtain_access_tokens({"mobile": "09121234567", "code": "1"}, request(), None)


@pytest.mark.django_db
def test_two_accounts_with_one_number_are_refused(app_answers):
    _, answers = app_answers
    answers["/api/login/check"] = {"status": "ok", "mobile": "09121234567"}
    for email in ("a@example.com", "b@example.com"):
        User.objects.create(email=email, private_metadata={"mobile": "09121234567"})
    with pytest.raises(ValidationError):
        make_plugin().external_obtain_access_tokens({"mobile": "09121234567", "code": "1"}, request(), None)


@pytest.mark.django_db
def test_an_inactive_customer_is_refused(app_answers):
    _, answers = app_answers
    answers["/api/login/check"] = {"status": "ok", "mobile": "09121234567"}
    User.objects.create(email="off@example.com", is_active=False, private_metadata={"mobile": "09121234567"})
    with pytest.raises(ValidationError) as error:
        make_plugin().external_obtain_access_tokens({"mobile": "09121234567", "code": "1"}, request(), None)
    assert error.value.error_dict["code"][0].code == "inactive"


@pytest.mark.django_db
@pytest.mark.parametrize(
    "answer",
    [{"status": "wrong", "triesLeft": 3}, {"status": "expired"}, {"status": "invalid_mobile"}, {"status": "disabled"}, None],
)
def test_a_code_the_app_does_not_accept_creates_no_one(app_answers, answer):
    _, answers = app_answers
    answers["/api/login/check"] = answer
    with pytest.raises(ValidationError):
        make_plugin().external_obtain_access_tokens({"mobile": "09121234567", "code": "1"}, request(), None)
    assert not User.objects.filter(email__startswith="m0912").exists()


def test_an_inactive_plugin_does_nothing(app_answers):
    asked, _ = app_answers
    plugin = make_plugin()
    plugin.active = False
    assert plugin.external_authentication_url({"mobile": "09121234567"}, request(), {"x": 1}) == {"x": 1}
    assert asked == []


def test_the_signature_matches_the_apps_format():
    body = json.dumps({"a": 1})
    header = client.signature_header("k", "send", body, 1_700_000_000)
    expected = hmac.new(b"k", f"1700000000.send.{body}".encode(), hashlib.sha256).hexdigest()
    assert header == f"t=1700000000,v2={expected}"


class FakeResponse:
    def __init__(self, content: bytes, signature: str | None, status_code: int = 200):
        self.status_code = status_code
        self.content = content
        self.headers = {"X-Sms-Login-Signature": signature} if signature else {}

    def json(self):
        return json.loads(self.content)


def answering(monkeypatch, sign):
    """requests.post answers {"status": "ok"}, signed by sign(request_mac, content)."""

    def fake_post(url, data, headers, **kwargs):
        request_mac = headers["X-Sms-Login-Signature"].split("v2=")[1]
        content = '{"status":"ok","mobile":"09121234567"}'.encode()
        return FakeResponse(content, sign(request_mac, content))

    monkeypatch.setattr(client.requests, "post", fake_post)


def mac(secret: str, request_mac: str, content: bytes) -> str:
    return "v2=" + hmac.new(secret.encode(), b"answer." + request_mac.encode() + b"." + content, hashlib.sha256).hexdigest()


def test_an_answer_signed_by_the_app_for_this_request_is_trusted(monkeypatch):
    answering(monkeypatch, lambda request_mac, content: mac(SECRET, request_mac, content))
    assert client.call("http://sms.local", SECRET, "/api/login/check", {}) == {"status": "ok", "mobile": "09121234567"}


@pytest.mark.parametrize(
    "sign",
    [
        lambda request_mac, content: None,
        lambda request_mac, content: mac("another-secret", request_mac, content),
        lambda request_mac, content: mac(SECRET, "0" * 64, content),
    ],
    ids=["unsigned", "other secret", "signed for another request"],
)
def test_an_answer_not_signed_for_this_request_is_ignored(monkeypatch, sign):
    answering(monkeypatch, sign)
    assert client.call("http://sms.local", SECRET, "/api/login/check", {}) is None


@pytest.mark.django_db
def test_a_placeholder_address_registered_with_a_password_is_never_taken_over(app_answers):
    _, answers = app_answers
    answers["/api/login/check"] = {"status": "ok", "mobile": "09121234567"}
    squatter = User.objects.create(email="m09121234567@sms-login.invalid")
    squatter.set_password("chosen-by-someone-else")
    squatter.save()
    with pytest.raises(ValidationError):
        make_plugin().external_obtain_access_tokens({"mobile": "09121234567", "code": "1"}, request(), None)
    squatter.refresh_from_db()
    assert "mobile" not in squatter.private_metadata


@pytest.mark.django_db
def test_a_placeholder_account_that_lost_its_number_gets_it_back_and_stays_passwordless(app_answers):
    _, answers = app_answers
    answers["/api/login/check"] = {"status": "ok", "mobile": "09121234567"}
    old = User.objects.create(email="m09121234567@sms-login.invalid", is_confirmed=False)
    old.set_unusable_password()
    old.save()
    tokens = make_plugin().external_obtain_access_tokens({"mobile": "09121234567", "code": "1"}, request(), None)
    old.refresh_from_db()
    assert tokens.user.pk == old.pk
    assert old.private_metadata == {"mobile": "09121234567"}
    assert old.is_confirmed and not old.has_usable_password()


def test_the_plugin_waits_longer_than_a_main_and_a_backup_panel_together(monkeypatch):
    seen = {}

    def fake_post(url, **kwargs):
        seen["timeout"] = kwargs["timeout"]
        raise client.requests.ConnectionError()

    monkeypatch.setattr(client.requests, "post", fake_post)
    assert client.call("http://sms.local", SECRET, "/api/login/send", {}) is None
    # The app tries the main panel then the backup, each for up to 8 seconds.
    assert seen["timeout"] > 2 * 8


@pytest.mark.django_db
def test_the_customer_is_found_with_a_query_saleors_metadata_index_can_serve(app_answers):
    _, answers = app_answers
    answers["/api/login/check"] = {"status": "ok", "mobile": "09121234567"}
    with CaptureQueriesContext(connection) as queries:
        make_plugin().external_obtain_access_tokens({"mobile": "09121234567", "code": "1"}, request(), None)
    lookup = next(q["sql"] for q in queries.captured_queries if "FOR UPDATE" in q["sql"])
    # Containment (@>) is what the GIN index on private_metadata answers; a key lookup (->) reads every row.
    assert '"account_user"."private_metadata" @>' in lookup
