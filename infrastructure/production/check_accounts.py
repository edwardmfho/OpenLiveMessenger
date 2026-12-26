"""Disposable staging checks against the pinned Synapse and real PostgreSQL."""
import hashlib
import hmac
import json
import secrets
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

import account_admin

BASE = "http://127.0.0.1:8008"
CLIENT = "/_matrix/client/v3"
SOCIAL = "/_synapse/client/openlivemessenger/v1/social"
BLOB = b"disposable-phase-6-media"


def request(method, path, data=None, token=None, status=200, binary=False):
    headers = {"Content-Type": "application/octet-stream" if binary else "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    body = (data if binary else json.dumps(data).encode()) if data is not None else None
    req = urllib.request.Request(BASE + path, data=body, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=10) as response:
            assert response.status == status, f"Unexpected response for {method}: {response.status}"
            return response.read() if binary else json.load(response)
    except urllib.error.HTTPError as error:
        assert error.code == status, f"Unexpected response for {method}: {error.code}"
        return None


def login(username, password, status=200):
    response = request("POST", CLIENT + "/login", {
        "type": "m.login.password", "identifier": {"type": "m.id.user", "user": username}, "password": password
    }, status=status)
    return response and response["access_token"]


def provision(username, role, registration):
    password = secrets.token_hex(24)
    route = "/_synapse/admin/v1/register"
    nonce = request("GET", route)["nonce"]
    message = "\x00".join((nonce, username, password, "admin" if role else "notadmin")).encode()
    mac = hmac.new(registration.encode(), message, hashlib.sha1).hexdigest()
    response = request("POST", route, {"nonce": nonce, "username": username, "password": password,
                                       "admin": role, "mac": mac})
    return response["user_id"], response["access_token"], password


def upload(token):
    result = request("POST", "/_matrix/media/v3/upload", BLOB, token, binary=True)
    return json.loads(result)["content_uri"].removeprefix("mxc://")


def social(token, action, **kwargs):
    return request("POST", SOCIAL, {"action": action, **kwargs}, token)


def baseline(first_token, second_token):
    def measure(index):
        token = first_token if index % 2 == 0 else second_token
        start = time.monotonic()
        request("GET", CLIENT + "/sync?timeout=0", token=token)
        social(token, "view")
        return (time.monotonic() - start) * 1000

    with ThreadPoolExecutor(max_workers=5) as executor:
        times = sorted(executor.map(measure, range(50)))
    print(f"Authenticated sync and social baseline at concurrency 5: p95 {times[47]:.1f} ms per pair", file=sys.stderr)


def seed(config):
    suffix = secrets.token_hex(4)
    registration = config["registration_shared_secret"]
    maintainer, moderator, _ = provision("operator" + suffix, True, registration)
    alice, a, _ = provision("alice" + suffix, False, registration)
    bob, b, password = provision("bob" + suffix, False, registration)
    admin = account_admin.Admin(moderator)

    social(a, "profile", displayName="Disposable contact", statusText="", avatar="blue")
    code = social(a, "create-code")["view"]["code"]
    social(b, "request", code=code)
    relationship = social(a, "view")["view"]["incoming"][0]["id"]
    social(a, "accept", id=relationship)
    assert social(b, "view")["view"]["contacts"][0]["userId"] == alice

    room = request("POST", CLIENT + "/createRoom", {"invite": [bob], "preset": "private_chat"}, a)["room_id"]
    room = urllib.parse.quote(room, safe="")
    request("POST", CLIENT + f"/join/{room}", {}, b)
    baseline(a, b)
    event = request("PUT", CLIENT + f"/rooms/{room}/send/m.room.encrypted/disposable", {
        "algorithm": "m.megolm.v1.aes-sha2", "ciphertext": "disposable-test-fixture"
    }, a)["event_id"]
    event = urllib.parse.quote(event, safe="")
    request("POST", CLIENT + f"/rooms/{room}/report/{event}", {"reason": "disposable moderation fixture"}, b)
    report = admin.request("GET", "/v1/event_reports?limit=1")["event_reports"][0]
    assert report["user_id"] == bob and report["sender"] == alice
    assert admin.request("GET", f"/v1/event_reports/{report['id']}")["reason"] == "disposable moderation fixture"
    admin.request("DELETE", f"/v1/event_reports/{report['id']}")

    removed_media = upload(a)
    saved_media = upload(b)
    first_password = secrets.token_hex(24)
    with patch("account_admin.getpass.getpass", return_value=first_password):
        with patch("builtins.input", return_value=alice):
            account_admin.reset_password(admin, alice)
    request("GET", CLIENT + "/account/whoami", token=a, status=401)
    localpart = alice.partition(":")[0][1:]
    recovered = login(localpart, first_password)
    version = request("POST", CLIENT + "/room_keys/version", {
        "algorithm": "m.megolm_backup.v1.curve25519-aes-sha2",
        "auth_data": {"public_key": "disposable-backup-key"}
    }, recovered)["version"]
    assert version
    with patch("builtins.input", side_effect=[alice, "ERASE"]):
        account_admin.erase_account(admin, alice)
    request("GET", CLIENT + "/account/whoami", token=recovered, status=401)
    login(localpart, first_password, status=403)
    assert social(b, "view")["view"]["contacts"] == []
    request("GET", "/_matrix/client/v1/media/download/" + removed_media, token=b, status=404)
    assert admin.request("GET", "/v2/users/" + urllib.parse.quote(alice, safe=""))["erased"]
    with account_admin.sqlite3.connect("file:" + account_admin.SOCIAL_DB + "?mode=ro", uri=True) as db:
        assert db.execute("SELECT count(*) FROM profiles WHERE user_id = ?", (alice,)).fetchone()[0] == 0
    social(b, "profile", displayName="Restorable profile", statusText="", avatar="rose")
    fixture = {"user": bob, "password": password, "media": saved_media, "room": room, "event": event}
    # This private fixture is redirected to a protected scratch file by the drill.
    print(json.dumps(fixture))


def verify_restore(fixture):
    token = login(fixture["user"].partition(":")[0][1:], fixture["password"])
    assert social(token, "view")["view"]["profile"]["displayName"] == "Restorable profile"
    assert request("GET", "/_matrix/client/v1/media/download/" + fixture["media"], token=token, binary=True) == BLOB
    path = CLIENT + f"/rooms/{fixture['room']}/event/{fixture['event']}"
    assert request("GET", path, token=token)["type"] == "m.room.encrypted"
    print("Restored Matrix account, encrypted event, media, and social profile verified")


if __name__ == "__main__":
    config = json.loads(Path("/data/homeserver.yaml").read_text())
    if config["server_name"] != "matrix.example.test":
        raise SystemExit("Account checks require a disposable matrix.example.test server")
    if sys.argv[1:] == ["seed"]:
        seed(config)
    elif sys.argv[1:] == ["verify-restore"]:
        verify_restore(json.load(sys.stdin))
    else:
        raise SystemExit("Use seed or verify-restore")
