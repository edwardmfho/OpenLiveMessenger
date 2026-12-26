"""Local, interactive administration through the pinned Synapse Admin API."""
import argparse
import getpass
import json
import sqlite3
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

BASE = "http://127.0.0.1:8008/_synapse/admin"
CONFIG = Path("/data/homeserver.yaml")
SOCIAL_DB = "/data/openlivemessenger-social/social.sqlite3"


class Admin:
    def __init__(self, token):
        self.token = token

    def request(self, method, path, body=None, missing_ok=False):
        payload = json.dumps(body).encode() if body is not None else None
        request = urllib.request.Request(
            BASE + path, data=payload, method=method,
            headers={"Authorization": "Bearer " + self.token, "Content-Type": "application/json"},
        )
        # The administrative endpoint is local and never redirects credentials.
        class LocalOnly(urllib.request.HTTPRedirectHandler):
            def redirect_request(self, req, fp, code, msg, headers, newurl):
                return None

        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), LocalOnly())
        try:
            with opener.open(request, timeout=60) as response:
                return json.load(response)
        except urllib.error.HTTPError as error:
            if error.code == 404 and missing_ok:
                return {}
            raise SystemExit(f"Synapse rejected the operation (HTTP {error.code})") from None
        except urllib.error.URLError:
            raise SystemExit("Synapse admin endpoint is unavailable") from None


def account_path(user):
    homeserver = json.loads(CONFIG.read_text())["server_name"]
    if not user.startswith("@") or user.partition(":")[2] != homeserver:
        raise SystemExit("Use the full local Matrix user ID")
    return urllib.parse.quote(user, safe="")


def identity_confirmed(user):
    print("Verify the request through the recovery channel enrolled before the incident.")
    if input("After verification, type the full Matrix user ID to proceed: ") != user:
        raise SystemExit("Identity confirmation did not match")


def reset_password(admin, user):
    path = account_path(user)
    account = admin.request("GET", f"/v2/users/{path}")
    if account["deactivated"] or account["admin"] or account["appservice_id"]:
        raise SystemExit("Use the incident procedure for administrative or service accounts")
    identity_confirmed(user)
    password = getpass.getpass("Temporary password (at least 16 characters): ")
    if len(password) < 16 or password != getpass.getpass("Repeat password: "):
        raise SystemExit("Password did not meet the requirements")
    admin.request("POST", f"/v1/reset_password/{path}", {"new_password": password, "logout_devices": True})
    print("Password reset requested and existing device sessions revoked")


def erase_account(admin, user):
    path = account_path(user)
    account = admin.request("GET", f"/v2/users/{path}")
    if account["admin"] or account["appservice_id"]:
        raise SystemExit("Use the incident procedure for administrative or service accounts")
    identity_confirmed(user)
    if input("Type ERASE to deactivate the account and remove its media: ") != "ERASE":
        raise SystemExit("Erasure cancelled")
    admin.request("POST", f"/v1/deactivate/{path}", {"erase": True})
    with sqlite3.connect(f"file:{SOCIAL_DB}?mode=ro", uri=True) as db:
        if not db.execute("SELECT 1 FROM deactivated_accounts WHERE user_id = ?", (user,)).fetchone():
            raise SystemExit("Social erasure is unconfirmed. Inspect the deployment and retry.")
    media_path = f"/v1/users/{path}/media?limit=100"
    count = 0
    while True:
        total = admin.request("DELETE", media_path)["total"]
        count += total
        if total == 0:
            break
    if admin.request("GET", media_path)["total"] != 0:
        raise SystemExit("Media erasure is incomplete. Retry this operation.")
    print(f"Account deactivated and marked erased, social data removed, {count} uploaded media items deleted")


def reports(admin, report_id):
    if report_id is not None:
        item = admin.request("GET", f"/v1/event_reports/{report_id}")
        # Keep untrusted text escaped for terminal display.
        print(json.dumps({key: item.get(key) for key in ("id", "received_ts", "reason", "score")}, ensure_ascii=True))
        return
    response = admin.request("GET", "/v1/event_reports?limit=25")
    print(json.dumps([{key: item[key] for key in ("id", "received_ts", "score")}
                      for item in response["event_reports"]]))


def expire_reports(admin, retain):
    cutoff = int((time.time() - 90 * 86400) * 1000)
    offset = 0
    expired = []
    while True:
        page = admin.request("GET", f"/v1/event_reports?dir=b&limit=100&from={offset}")
        expired.extend(item["id"] for item in page["event_reports"]
                       if item["received_ts"] < cutoff and item["id"] not in retain)
        offset = page.get("next_token")
        if offset is None:
            break
    print(f"{len(expired)} reports are older than 90 days")
    if expired and input("Type EXPIRE after verifying the legal-hold exceptions: ") == "EXPIRE":
        for report_id in set(expired):
            admin.request("DELETE", f"/v1/event_reports/{report_id}", missing_ok=True)
        print("Expired reports deleted")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    subcommands = parser.add_subparsers(dest="action", required=True)
    for action in ("reset-password", "erase-account"):
        subcommands.add_parser(action).add_argument("user")
    subcommands.add_parser("reports").add_argument("report_id", nargs="?", type=int)
    subcommands.add_parser("expire-reports").add_argument("--hold", action="append", default=[], type=int)
    args = parser.parse_args()
    if not sys.stdin.isatty():
        raise SystemExit("Use a private interactive terminal")
    token = getpass.getpass("Synapse administrator token: ")
    if not token or any(char.isspace() for char in token):
        raise SystemExit("A valid administrator token is required")
    admin = Admin(token)
    if args.action == "reset-password":
        reset_password(admin, args.user)
    elif args.action == "erase-account":
        erase_account(admin, args.user)
    elif args.action == "reports":
        reports(admin, args.report_id)
    else:
        expire_reports(admin, set(args.hold))


if __name__ == "__main__":
    main()
