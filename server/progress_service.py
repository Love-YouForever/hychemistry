"""Learning progress, accounts, achievements and leaderboard service.

Lightweight account + study-record backend for 元素幻语, persisted with SQLite
(standard library only, no extra dependency). Designed to be mounted on the
existing Flask app in ``backend_server.py`` through thin route wrappers.

Features
- register / login / guest / logout / me  (token based, PBKDF2 password hash)
- record_event: any study action (chat/quiz/experiment/game/read/voice/...)
- summary: personal centre aggregation (score, stats, achievements, wrongs,
  favourites, recent activity)
- leaderboard: top users by accumulated score
"""
from __future__ import annotations

import hashlib
import os
import secrets
import sqlite3
import time
from pathlib import Path

DB_PATH = Path(__file__).resolve().parent / "progress.db"

# Points granted implicitly when the client does not supply an explicit score.
SCORE_MAP = {
    "chat": 2,
    "read": 3,
    "experiment": 8,
    "game": 5,
    "voice": 1,
    "favorite": 0,
    "wrong": 0,
    "quiz": 0,  # quiz score is supplied by caller (0..10)
}

# Achievement definitions: id -> (name, description, predicate(stats) -> bool,
# progress(stats) -> (current, target))
ACHIEVEMENTS = [
    ("first_chat", "初次对话", "完成第一次 AI 提问", lambda s: s["chat"] >= 1, lambda s: (min(s["chat"], 1), 1)),
    ("chat_20", "好奇宝宝", "累计 20 次 AI 提问", lambda s: s["chat"] >= 20, lambda s: (min(s["chat"], 20), 20)),
    ("quiz_full_1", "配平新手", "首次测验满分", lambda s: s["quiz_full"] >= 1, lambda s: (min(s["quiz_full"], 1), 1)),
    ("quiz_full_10", "配平达人", "累计 10 次测验满分", lambda s: s["quiz_full"] >= 10, lambda s: (min(s["quiz_full"], 10), 10)),
    ("lab_1", "实验员", "完成第一次虚拟实验", lambda s: s["experiment"] >= 1, lambda s: (min(s["experiment"], 1), 1)),
    ("lab_5", "安全卫士", "完成 5 次虚拟实验", lambda s: s["experiment"] >= 5, lambda s: (min(s["experiment"], 5), 5)),
    ("read_10", "博览群书", "学习 10 种不同元素", lambda s: s["elements"] >= 10, lambda s: (min(s["elements"], 10), 10)),
    ("fav_5", "收藏家", "收藏 5 个知识点", lambda s: s["favorite"] >= 5, lambda s: (min(s["favorite"], 5), 5)),
    ("days_3", "坚持学习", "累计活跃 3 天", lambda s: s["days"] >= 3, lambda s: (min(s["days"], 3), 3)),
    ("game_1", "寓教于乐", "完成一次化学小游戏", lambda s: s["game"] >= 1, lambda s: (min(s["game"], 1), 1)),
]


def _conn():
    conn = sqlite3.connect(str(DB_PATH), timeout=10)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    return conn


def init_db():
    with _conn() as c:
        c.execute(
            """CREATE TABLE IF NOT EXISTS users(
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                username TEXT UNIQUE,
                password_hash TEXT,
                is_guest INTEGER DEFAULT 0,
                created_at REAL)"""
        )
        c.execute(
            """CREATE TABLE IF NOT EXISTS sessions(
                token TEXT PRIMARY KEY,
                user_id INTEGER,
                created_at REAL)"""
        )
        c.execute(
            """CREATE TABLE IF NOT EXISTS events(
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER,
                kind TEXT,
                ref TEXT,
                score REAL DEFAULT 0,
                meta TEXT,
                created_at REAL)"""
        )
        c.execute("CREATE INDEX IF NOT EXISTS idx_events_user ON events(user_id)")
        # 头像列：老库平滑迁移（为空表示用默认烧杯头像）
        cols = {r[1] for r in c.execute("PRAGMA table_info(users)").fetchall()}
        if "avatar" not in cols:
            c.execute("ALTER TABLE users ADD COLUMN avatar TEXT DEFAULT ''")


def _hash(password: str, salt: str) -> str:
    return hashlib.pbkdf2_hmac(
        "sha256", password.encode("utf-8"), salt.encode("utf-8"), 60000
    ).hex()


def _issue_token(user_id: int) -> str:
    token = secrets.token_hex(24)
    with _conn() as c:
        c.execute(
            "INSERT INTO sessions(token,user_id,created_at) VALUES(?,?,?)",
            (token, user_id, time.time()),
        )
    return token


def _user_by_token(token: str):
    if not token:
        return None
    with _conn() as c:
        row = c.execute(
            "SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=?",
            (token,),
        ).fetchone()
    return row


def public_user(row):
    try:
        avatar = row["avatar"] or ""
    except (IndexError, KeyError):
        avatar = ""
    return {
        "id": row["id"],
        "username": row["username"],
        "is_guest": bool(row["is_guest"]),
        "avatar": avatar,
    }


def register(username: str, password: str):
    username = (username or "").strip()
    if not (2 <= len(username) <= 24):
        return {"ok": False, "error": "用户名长度需为 2-24 个字符"}
    if not (4 <= len(password or "") <= 64):
        return {"ok": False, "error": "密码长度需为 4-64 个字符"}
    try:
        with _conn() as c:
            cur = c.execute(
                "INSERT INTO users(username,password_hash,is_guest,created_at) VALUES(?,?,0,?)",
                (username, _hash(password, username), time.time()),
            )
            user_id = cur.lastrowid
    except sqlite3.IntegrityError:
        return {"ok": False, "error": "该用户名已被注册"}
    return {"ok": True, "token": _issue_token(user_id), "user": {"id": user_id, "username": username, "is_guest": False}}


def login(username: str, password: str):
    username = (username or "").strip()
    with _conn() as c:
        row = c.execute("SELECT * FROM users WHERE username=? AND is_guest=0", (username,)).fetchone()
    if not row or row["password_hash"] != _hash(password or "", username):
        return {"ok": False, "error": "用户名或密码错误"}
    return {"ok": True, "token": _issue_token(row["id"]), "user": public_user(row)}


def guest():
    name = "游客" + secrets.token_hex(3)
    with _conn() as c:
        cur = c.execute(
            "INSERT INTO users(username,password_hash,is_guest,created_at) VALUES(?,?,1,?)",
            (name, "", time.time()),
        )
        user_id = cur.lastrowid
    return {"ok": True, "token": _issue_token(user_id), "user": {"id": user_id, "username": name, "is_guest": True}}


def logout(token: str):
    with _conn() as c:
        c.execute("DELETE FROM sessions WHERE token=?", (token,))
    return {"ok": True}


def me(token: str):
    row = _user_by_token(token)
    if not row:
        return {"ok": False, "error": "未登录或登录已过期"}
    return {"ok": True, "user": public_user(row)}


def set_avatar(token: str, avatar: str):
    """设置头像：接受空值（恢复默认烧杯）、data:image/* base64 或 http(s) 链接。"""
    row = _user_by_token(token)
    if not row:
        return {"ok": False, "error": "未登录或登录已过期"}
    avatar = (avatar or "").strip()
    if avatar and not (avatar.startswith("data:image/") or avatar.startswith("http")):
        return {"ok": False, "error": "头像格式不支持"}
    if len(avatar) > 400000:
        return {"ok": False, "error": "头像图片过大（请小于 300KB）"}
    with _conn() as c:
        c.execute("UPDATE users SET avatar=? WHERE id=?", (avatar, row["id"]))
    user = public_user(row)
    user["avatar"] = avatar
    return {"ok": True, "user": user}


def _stats(c, user_id: int):
    def scalar(sql, *args):
        return c.execute(sql, args).fetchone()[0] or 0

    days = scalar(
        "SELECT COUNT(DISTINCT date(created_at,'unixepoch','localtime')) FROM events WHERE user_id=?",
        user_id,
    )
    return {
        "chat": scalar("SELECT COUNT(*) FROM events WHERE user_id=? AND kind='chat'", user_id),
        "quiz": scalar("SELECT COUNT(*) FROM events WHERE user_id=? AND kind='quiz'", user_id),
        "quiz_full": scalar("SELECT COUNT(*) FROM events WHERE user_id=? AND kind='quiz' AND score>=10", user_id),
        "experiment": scalar("SELECT COUNT(*) FROM events WHERE user_id=? AND kind='experiment'", user_id),
        "game": scalar("SELECT COUNT(*) FROM events WHERE user_id=? AND kind='game'", user_id),
        "read": scalar("SELECT COUNT(*) FROM events WHERE user_id=? AND kind='read'", user_id),
        "elements": scalar("SELECT COUNT(DISTINCT ref) FROM events WHERE user_id=? AND kind='read'", user_id),
        "passed": scalar(
            "SELECT COUNT(DISTINCT ref) FROM events WHERE user_id=? AND kind='quiz' AND score>=6",
            user_id,
        ),
        "favorite": scalar("SELECT COUNT(*) FROM events WHERE user_id=? AND kind='favorite'", user_id),
        "days": days,
    }


def record_event(token: str, kind: str, ref: str = "", score=None, meta: str = ""):
    row = _user_by_token(token)
    if not row:
        return {"ok": False, "error": "未登录"}
    kind = (kind or "").strip() or "chat"
    if score is None:
        score = SCORE_MAP.get(kind, 0)
    try:
        score = float(score)
    except (TypeError, ValueError):
        score = 0.0
    user_id = row["id"]
    with _conn() as c:
        c.execute(
            "INSERT INTO events(user_id,kind,ref,score,meta,created_at) VALUES(?,?,?,?,?,?)",
            (user_id, kind, ref or "", score, meta or "", time.time()),
        )
        total = c.execute("SELECT COALESCE(SUM(score),0) FROM events WHERE user_id=?", (user_id,)).fetchone()[0]
        stats = _stats(c, user_id)
    unlocked = [a[1] for a in ACHIEVEMENTS if a[3](stats)]
    return {"ok": True, "total_score": round(total, 1), "unlocked": unlocked}


def summary(token: str):
    row = _user_by_token(token)
    if not row:
        return {"ok": False, "error": "未登录"}
    user_id = row["id"]
    with _conn() as c:
        total = c.execute("SELECT COALESCE(SUM(score),0) FROM events WHERE user_id=?", (user_id,)).fetchone()[0]
        stats = _stats(c, user_id)
        recent = [
            dict(r)
            for r in c.execute(
                "SELECT kind,ref,score,meta,created_at FROM events WHERE user_id=? ORDER BY id DESC LIMIT 12",
                (user_id,),
            ).fetchall()
        ]
        favorites = [
            r["ref"]
            for r in c.execute(
                "SELECT ref FROM events WHERE user_id=? AND kind='favorite' GROUP BY ref ORDER BY MAX(id) DESC LIMIT 40",
                (user_id,),
            ).fetchall()
        ]
        wrongs = [
            dict(r)
            for r in c.execute(
                "SELECT ref,meta,created_at FROM events WHERE user_id=? AND kind='wrong' ORDER BY id DESC LIMIT 20",
                (user_id,),
            ).fetchall()
        ]
        passed = [
            r["ref"]
            for r in c.execute(
                "SELECT DISTINCT ref FROM events WHERE user_id=? AND kind='quiz' AND score>=6",
                (user_id,),
            ).fetchall()
        ]
    achievements = []
    for aid, name, desc, pred, prog in ACHIEVEMENTS:
        cur, target = prog(stats)
        achievements.append(
            {"id": aid, "name": name, "desc": desc, "unlocked": bool(pred(stats)), "current": cur, "target": target}
        )
    return {
        "ok": True,
        "user": public_user(row),
        "total_score": round(total, 1),
        "stats": stats,
        "achievements": achievements,
        "favorites": favorites,
        "wrongs": wrongs,
        "passed": passed,
        "recent": recent,
    }


def leaderboard(limit: int = 10):
    with _conn() as c:
        rows = c.execute(
            """SELECT u.username, u.is_guest, COALESCE(SUM(e.score),0) AS score,
                      COUNT(e.id) AS events
               FROM users u LEFT JOIN events e ON e.user_id=u.id
               GROUP BY u.id ORDER BY score DESC, events DESC LIMIT ?""",
            (limit,),
        ).fetchall()
    board = [
        {
            "rank": i + 1,
            "username": r["username"],
            "is_guest": bool(r["is_guest"]),
            "score": round(r["score"], 1),
            "events": r["events"],
        }
        for i, r in enumerate(rows)
    ]
    return {"ok": True, "board": board}


# Initialise schema on import so first request never fails.
init_db()
