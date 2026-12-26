import json
import re
import secrets
import sqlite3
import time
from contextlib import closing, contextmanager
from pathlib import Path
from uuid import uuid4

from synapse.module_api import DirectServeJsonResource, ModuleApi, NOT_SPAM, errors
from twisted.internet.threads import deferToThread

ENDPOINT = b"/_synapse/client/openlivemessenger/v1/social"
CODE = re.compile(r"[A-Za-z0-9_-]{24}")
IDENTIFIER = re.compile(r"[0-9a-f]{32}")
USER_ID = re.compile(r"@[^\s:]+:[^\s]+")
MODES = ("available", "busy", "away", "invisible")
AVATARS = ("blue", "teal", "violet", "amber", "rose")
CONTACT_LIMIT = 100
PENDING_LIMIT = 20
BLOCK_LIMIT = 200
LEASE_SECONDS = 20

SCHEMA = """
CREATE TABLE IF NOT EXISTS profiles (
    user_id TEXT PRIMARY KEY,
    display_name TEXT NOT NULL DEFAULT '',
    status_text TEXT NOT NULL DEFAULT '',
    avatar TEXT NOT NULL DEFAULT 'blue',
    mode TEXT NOT NULL DEFAULT 'invisible',
    mode_version INTEGER NOT NULL DEFAULT 0,
    online_id TEXT
);
CREATE TABLE IF NOT EXISTS leases (
    user_id TEXT NOT NULL REFERENCES profiles(user_id),
    device_id TEXT NOT NULL,
    expires REAL NOT NULL,
    PRIMARY KEY (user_id, device_id)
);
CREATE TABLE IF NOT EXISTS codes (
    code TEXT PRIMARY KEY,
    user_id TEXT NOT NULL UNIQUE,
    expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS social_lease_expiry ON leases(expires);
CREATE INDEX IF NOT EXISTS social_code_expiry ON codes(expires);
CREATE TABLE IF NOT EXISTS relationships (
    id TEXT PRIMARY KEY,
    first_user TEXT NOT NULL,
    second_user TEXT NOT NULL,
    sender TEXT NOT NULL,
    created INTEGER NOT NULL,
    accepted INTEGER NOT NULL DEFAULT 0,
    UNIQUE (first_user, second_user)
);
CREATE INDEX IF NOT EXISTS social_relationship_recipient ON relationships(second_user);
CREATE INDEX IF NOT EXISTS social_pending_expiry ON relationships(created) WHERE accepted = 0;
CREATE TABLE IF NOT EXISTS preferences (
    relationship TEXT NOT NULL REFERENCES relationships(id) ON DELETE CASCADE,
    owner TEXT NOT NULL,
    favourite INTEGER NOT NULL,
    group_name TEXT NOT NULL,
    PRIMARY KEY (relationship, owner)
);
CREATE TABLE IF NOT EXISTS blocks (
    owner TEXT NOT NULL,
    target TEXT NOT NULL,
    PRIMARY KEY (owner, target)
);
CREATE TABLE IF NOT EXISTS request_budget (
    user_id TEXT PRIMARY KEY,
    minute INTEGER NOT NULL,
    attempts INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS deactivated_accounts (
    user_id TEXT PRIMARY KEY
);
"""


def text_limit(value, limit):
    return (isinstance(value, str) and
            len(value.encode("utf-16-le", errors="surrogatepass")) <= limit and
            not re.search(r"[\x00-\x1f\x7f-\x9f\ud800-\udfff\u202a-\u202e\u2066-\u2069]", value))


def validate(raw):
    if not isinstance(raw, dict) or not isinstance(raw.get("action"), str):
        raise ValueError
    action = raw["action"]
    checks = {
        "view": {},
        "sync": {},
        "leave": {},
        "create-code": {},
        "revoke-code": {"code": lambda v: isinstance(v, str) and CODE.fullmatch(v)},
        "request": {"code": lambda v: isinstance(v, str) and CODE.fullmatch(v)},
        "accept": {"id": lambda v: isinstance(v, str) and IDENTIFIER.fullmatch(v)},
        "decline": {"id": lambda v: isinstance(v, str) and IDENTIFIER.fullmatch(v)},
        "remove": {"id": lambda v: isinstance(v, str) and IDENTIFIER.fullmatch(v)},
        "block": {"userId": lambda v: text_limit(v, 255) and USER_ID.fullmatch(v)},
        "unblock": {"userId": lambda v: text_limit(v, 255) and USER_ID.fullmatch(v)},
        "profile": {
            "displayName": lambda v: text_limit(v, 60),
            "statusText": lambda v: text_limit(v, 140),
            "avatar": lambda v: v in AVATARS,
        },
        "presence": {
            "mode": lambda v: v in MODES,
            "version": lambda v: type(v) is int and 0 <= v < 2**53 - 1,
        },
        "group": {"id": lambda v: isinstance(v, str) and IDENTIFIER.fullmatch(v),
                  "group": lambda v: text_limit(v, 40)},
        "favourite": {"id": lambda v: isinstance(v, str) and IDENTIFIER.fullmatch(v),
                      "favourite": lambda v: type(v) is bool},
    }
    fields = checks.get(action)
    if fields is None or raw.keys() != fields.keys() | {"action"}:
        raise ValueError
    if not all(check(raw[field]) for field, check in fields.items()):
        raise ValueError
    return raw


class SocialStore:
    def __init__(self, directory):
        directory.mkdir(mode=0o700, exist_ok=True)
        self.path = directory / "social.sqlite3"
        self.path.touch(mode=0o600, exist_ok=True)
        with closing(sqlite3.connect(self.path)) as db, db:
            db.executescript(SCHEMA)
            db.execute("DELETE FROM leases")

    @contextmanager
    def transaction(self):
        with closing(sqlite3.connect(self.path, timeout=2)) as db, db:
            db.row_factory = sqlite3.Row
            db.execute("PRAGMA foreign_keys = ON")
            db.execute("PRAGMA secure_delete = ON")
            db.execute("BEGIN IMMEDIATE")
            yield db

    def set_deactivated(self, user, deactivated):
        with self.transaction() as db:
            if not deactivated:
                db.execute("DELETE FROM deactivated_accounts WHERE user_id = ?", (user,))
                return
            db.execute("INSERT OR IGNORE INTO deactivated_accounts VALUES (?)", (user,))
            db.execute("DELETE FROM relationships WHERE first_user = ? OR second_user = ?", (user, user))
            db.execute("DELETE FROM preferences WHERE owner = ?", (user,))
            db.execute("DELETE FROM blocks WHERE owner = ? OR target = ?", (user, user))
            db.execute("DELETE FROM request_budget WHERE user_id = ?", (user,))
            db.execute("DELETE FROM codes WHERE user_id = ?", (user,))
            db.execute("DELETE FROM leases WHERE user_id = ?", (user,))
            db.execute("DELETE FROM profiles WHERE user_id = ?", (user,))

    @staticmethod
    def is_blocked(db, first, second):
        return db.execute(
            """SELECT 1 FROM blocks WHERE (owner = ? AND target = ?)
                                       OR (owner = ? AND target = ?)""",
            (first, second, second, first),
        ).fetchone() is not None

    def blocked(self, first, second):
        with self.transaction() as db:
            return self.is_blocked(db, first, second)

    @staticmethod
    def relationship_count(db, user, accepted):
        return db.execute(
            """SELECT count(*) FROM relationships
               WHERE (first_user = ? OR second_user = ?) AND accepted = ?""",
            (user, user, accepted),
        ).fetchone()[0]

    def request(self, db, user, code, now):
        minute = now // 60
        budget = db.execute(
            """INSERT INTO request_budget VALUES (?, ?, 1)
               ON CONFLICT(user_id) DO UPDATE SET minute = excluded.minute,
                 attempts = CASE WHEN minute = excluded.minute THEN min(attempts + 1, 11) ELSE 1 END
               RETURNING attempts""",
            (user, minute),
        ).fetchone()[0]
        if budget > 10:
            return "rate"
        found = db.execute("SELECT user_id FROM codes WHERE code = ?", (code,)).fetchone()
        if not found:
            return None
        target = found["user_id"]
        if user == target or self.is_blocked(db, user, target):
            return None
        first, second = sorted((user, target))
        if (self.relationship_count(db, user, 0) >= PENDING_LIMIT or
                self.relationship_count(db, target, 0) >= PENDING_LIMIT):
            return None
        created = db.execute(
            """INSERT INTO relationships (id, first_user, second_user, sender, created)
               VALUES (?, ?, ?, ?, ?) ON CONFLICT(first_user, second_user) DO NOTHING""",
            (uuid4().hex, first, second, user, now),
        ).rowcount
        if created:
            db.execute("DELETE FROM codes WHERE code = ?", (code,))
        return None

    @staticmethod
    def block(db, user, target):
        if user == target or db.execute("SELECT 1 FROM deactivated_accounts WHERE user_id = ?", (target,)).fetchone():
            return None
        if not db.execute("SELECT 1 FROM blocks WHERE owner = ? AND target = ?", (user, target)).fetchone():
            count = db.execute("SELECT count(*) FROM blocks WHERE owner = ?", (user,)).fetchone()[0]
            if count >= BLOCK_LIMIT:
                return "limit"
            db.execute("INSERT INTO blocks VALUES (?, ?)", (user, target))
        db.execute("DELETE FROM relationships WHERE first_user = ? AND second_user = ?", sorted((user, target)))
        return None

    @staticmethod
    def heartbeat(db, user, device, now):
        mode = db.execute("SELECT mode FROM profiles WHERE user_id = ?", (user,)).fetchone()[0]
        if mode == "invisible":
            return
        if not db.execute("SELECT 1 FROM leases WHERE user_id = ? LIMIT 1", (user,)).fetchone():
            db.execute("UPDATE profiles SET online_id = ? WHERE user_id = ?", (uuid4().hex, user))
        db.execute(
            """INSERT INTO leases VALUES (?, ?, ?) ON CONFLICT(user_id, device_id)
               DO UPDATE SET expires = excluded.expires""",
            (user, device, now + LEASE_SECONDS),
        )

    def change_relationship(self, db, user, command):
        row = db.execute(
            "SELECT * FROM relationships WHERE id = ? AND (first_user = ? OR second_user = ?)",
            (command["id"], user, user),
        ).fetchone()
        if not row:
            return None
        peer = row["second_user"] if row["first_user"] == user else row["first_user"]
        recipient = row["sender"] == peer
        action = command["action"]
        if (action == "decline" and recipient and not row["accepted"]) or (action == "remove" and row["accepted"]):
            db.execute("DELETE FROM relationships WHERE id = ?", (row["id"],))
        elif action == "accept" and recipient and not row["accepted"]:
            if any(self.relationship_count(db, member, 1) >= CONTACT_LIMIT for member in (user, peer)):
                return "limit"
            db.execute("UPDATE relationships SET accepted = 1 WHERE id = ?", (row["id"],))
        elif action == "group" and row["accepted"]:
            db.execute(
                """INSERT INTO preferences VALUES (?, ?, 0, ?)
                   ON CONFLICT(relationship, owner) DO UPDATE SET group_name = excluded.group_name""",
                (row["id"], user, command["group"].strip()),
            )
        elif action == "favourite" and row["accepted"]:
            db.execute(
                """INSERT INTO preferences VALUES (?, ?, ?, '')
                   ON CONFLICT(relationship, owner) DO UPDATE SET favourite = excluded.favourite""",
                (row["id"], user, command["favourite"]),
            )
        return None

    @staticmethod
    def snapshot(db, user):
        own = db.execute("SELECT * FROM profiles WHERE user_id = ?", (user,)).fetchone()
        code = db.execute("SELECT code FROM codes WHERE user_id = ?", (user,)).fetchone()
        rows = db.execute(
            """WITH pairs AS (
                SELECT id, sender, accepted,
                       CASE WHEN first_user = :user THEN second_user ELSE first_user END AS peer
                FROM relationships WHERE first_user = :user OR second_user = :user
            )
            SELECT pairs.*, profile.display_name, profile.status_text, profile.avatar,
                   CASE WHEN profile.mode != 'invisible' AND EXISTS
                        (SELECT 1 FROM leases WHERE user_id = pairs.peer)
                        THEN profile.mode ELSE 'offline' END AS presence,
                   profile.online_id, prefs.favourite, prefs.group_name
            FROM pairs JOIN profiles AS profile ON profile.user_id = pairs.peer
            LEFT JOIN preferences AS prefs ON prefs.relationship = pairs.id AND prefs.owner = :user
            WHERE accepted = 1 OR sender != :user
            ORDER BY pairs.peer""",
            {"user": user},
        )
        contacts, incoming = [], []
        for row in rows:
            item = {"id": row["id"], "userId": row["peer"]}
            if not row["accepted"]:
                incoming.append(item)
                continue
            online = row["presence"] != "offline"
            contacts.append({
                **item,
                "displayName": row["display_name"],
                "statusText": row["status_text"] if online else "",
                "avatar": row["avatar"],
                "presence": row["presence"],
                "onlineId": row["online_id"] if online else None,
                "group": row["group_name"] or "",
                "favourite": bool(row["favourite"]),
            })
        return {
            "kind": "view",
            "view": {
                "profile": {"displayName": own["display_name"], "statusText": own["status_text"],
                            "avatar": own["avatar"], "mode": own["mode"], "modeVersion": own["mode_version"]},
                "code": code["code"] if code else None,
                "contacts": contacts,
                "incoming": incoming,
                "blocked": [row["target"] for row in db.execute(
                    "SELECT target FROM blocks WHERE owner = ? ORDER BY target", (user,)
                )],
            },
        }

    def handle(self, user, device, command):
        action = command["action"]
        now = int(time.time())
        lease_time = time.monotonic()
        reason = None
        with self.transaction() as db:
            if db.execute("SELECT 1 FROM deactivated_accounts WHERE user_id = ?", (user,)).fetchone():
                raise errors.SynapseError(403, "Local account deactivated", errors.Codes.FORBIDDEN)
            db.execute("INSERT OR IGNORE INTO profiles (user_id) VALUES (?)", (user,))
            db.execute("DELETE FROM codes WHERE expires <= ?", (now,))
            db.execute("DELETE FROM relationships WHERE accepted = 0 AND created <= ?", (now - 7 * 86400,))
            db.execute("DELETE FROM leases WHERE expires <= ?", (lease_time,))
            if action == "sync":
                self.heartbeat(db, user, device, lease_time)
            elif action == "leave":
                db.execute("DELETE FROM leases WHERE user_id = ? AND device_id = ?", (user, device))
                return {"kind": "ok"}
            elif action == "presence":
                changed = db.execute(
                    """UPDATE profiles SET mode = ?, mode_version = mode_version + 1
                       WHERE user_id = ? AND mode_version = ?""",
                    (command["mode"], user, command["version"]),
                ).rowcount
                if not changed:
                    reason = "conflict"
                elif command["mode"] == "invisible":
                    db.execute("DELETE FROM leases WHERE user_id = ?", (user,))
                else:
                    self.heartbeat(db, user, device, lease_time)
            elif action == "profile":
                db.execute(
                    "UPDATE profiles SET display_name = ?, status_text = ?, avatar = ? WHERE user_id = ?",
                    (command["displayName"].strip(), command["statusText"].strip(), command["avatar"], user),
                )
            elif action == "create-code":
                db.execute("INSERT OR IGNORE INTO codes VALUES (?, ?, ?)",
                           (secrets.token_urlsafe(18), user, now + 86400))
            elif action == "revoke-code":
                db.execute("DELETE FROM codes WHERE code = ? AND user_id = ?", (command["code"], user))
            elif action == "request":
                reason = self.request(db, user, command["code"], now)
                return {"kind": "error", "reason": reason} if reason else {"kind": "ok"}
            elif action == "block":
                reason = self.block(db, user, command["userId"])
            elif action == "unblock":
                db.execute("DELETE FROM blocks WHERE owner = ? AND target = ?", (user, command["userId"]))
            elif action in ("accept", "decline", "remove", "group", "favourite"):
                reason = self.change_relationship(db, user, command)
            return {"kind": "error", "reason": reason} if reason else self.snapshot(db, user)


class SocialResource(DirectServeJsonResource):
    isLeaf = True

    def __init__(self, api, store):
        super().__init__()
        self.api = api
        self.store = store

    async def _async_render_OPTIONS(self, request):
        return 200, {}

    async def _async_render_POST(self, request):
        request.setHeader(b"Cache-Control", b"no-store")
        if request.uri != ENDPOINT:
            raise errors.SynapseError(404, "Unknown social endpoint", errors.Codes.NOT_FOUND)
        authorization = request.requestHeaders.getRawHeaders(b"Authorization", [])
        if len(authorization) != 1 or not authorization[0].startswith(b"Bearer "):
            raise errors.SynapseError(401, "Device authentication required", errors.Codes.MISSING_TOKEN)
        requester = await self.api.get_user_by_req(request)
        user = requester.user.to_string()
        if (not requester.device_id or requester.app_service_id is not None or requester.authenticated_entity != user or
                not self.api.is_mine(user)):
            raise errors.SynapseError(403, "Local device required", errors.Codes.FORBIDDEN)
        if request.getHeader("Content-Type") != "application/json":
            raise errors.SynapseError(400, "Expected JSON request", errors.Codes.BAD_JSON)
        try:
            payload = request.content.read(2049)
            if len(payload) > 2048:
                raise ValueError
            command = validate(json.loads(payload.decode("utf-8")))
            if command["action"] in ("block", "unblock") and not self.api.is_mine(command["userId"]):
                raise ValueError
        except (ValueError, RecursionError):
            raise errors.SynapseError(400, "Invalid social request", errors.Codes.BAD_JSON) from None
        result = await deferToThread(self.store.handle, user, requester.device_id, command)
        return 200, result


class SocialModule:
    def __init__(self, config, api: ModuleApi):
        if api.worker_app:
            raise errors.ConfigError("Social presence requires a single Synapse process")
        self.store = SocialStore(Path(config["directory"]))
        api.register_web_resource(ENDPOINT.decode(), SocialResource(api, self.store))
        api.register_spam_checker_callbacks(user_may_invite=self.user_may_invite)
        api.register_third_party_rules_callbacks(
            on_user_deactivation_status_changed=self.on_user_deactivation_status_changed,
        )

    async def on_user_deactivation_status_changed(self, user_id, deactivated, by_admin):
        await deferToThread(self.store.set_deactivated, user_id, deactivated)

    async def user_may_invite(self, inviter, invitee, room_id):
        try:
            blocked = await deferToThread(self.store.blocked, inviter, invitee)
        except sqlite3.Error:
            return errors.Codes.FORBIDDEN
        return errors.Codes.FORBIDDEN if blocked else NOT_SPAM
