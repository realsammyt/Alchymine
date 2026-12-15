"""Tests for ``/api/v1/purpose`` and ``/api/v1/purpose/summary`` (#339).

The contract: a signed-in member stores one private purpose path,
encrypted at rest, with no intake required. Every write is a
compare-and-set on an opaque revision, so stale tabs and races answer
409 instead of overwriting. Mutations echo the ``user_id`` their page
loaded with and are refused (409) if the session now belongs to someone
else; the owner always comes from auth. Every answer is no-store, and a
refused body is not echoed back.
"""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncGenerator, Iterator
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

import alchymine.db.models  # noqa: F401 (registers the models with metadata)
from alchymine.api.auth import create_access_token, get_current_account
from alchymine.api.deps import get_db_session
from alchymine.api.main import app
from alchymine.db import purpose_paths
from alchymine.db.encryption import decrypt_value
from alchymine.db.models import User

from .conftest import TEST_USER_ID, override_account

PURPOSE = "/api/v1/purpose"
SUMMARY = "/api/v1/purpose/summary"
OTHER_USER_ID = "user-2"
PRIVATE_TEXT = "my private reflection about my sister"


def checkin(day: str, **overrides: Any) -> dict[str, Any]:
    return {"day": day, "outcome": "tried", "energy": "more", "note": "", **overrides}


def experiment(**overrides: Any) -> dict[str, Any]:
    return {
        "value": "Care",
        "strength": "Listening",
        "audience": "My team",
        "moment": "",
        "direction": "Help one person feel heard each day",
        "action": "Ask one open question at standup",
        "cue": "When I open my laptop",
        "fallback": "Send one thank-you message",
        "signal": "Someone shares more than usual",
        "minutes": 5,
        "start_day": "2026-12-01",
        "review_day": "2026-12-14",
        "checkins": [],
        "review": None,
        **overrides,
    }


def reviewed(**overrides: Any) -> dict[str, Any]:
    review = {"day": "2026-12-14", "decision": "adjust", "learning": "Mornings work better"}
    return experiment(**{"review": review, **overrides})


def a_path(*experiments: dict[str, Any]) -> dict[str, Any]:
    return {"experiments": list(experiments) or [experiment()]}


@pytest.fixture
def session_factory(
    tmp_path, api_db_loop, init_sqlite_schema
) -> Iterator[async_sessionmaker[AsyncSession]]:
    """A file-backed SQLite engine, so separate sessions really are separate."""
    engine = create_async_engine(
        f"sqlite+aiosqlite:///{tmp_path / 'purpose.db'}", connect_args={"timeout": 15}
    )
    loop = api_db_loop
    loop.run_until_complete(init_sqlite_schema(engine))
    factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)

    async def _override_session() -> AsyncGenerator[AsyncSession, None]:
        async with factory() as session:
            try:
                yield session
                await session.commit()
            except Exception:
                await session.rollback()
                raise

    app.dependency_overrides[get_db_session] = _override_session
    factory.loop = loop  # type: ignore[attr-defined]
    try:
        yield factory
    finally:
        app.dependency_overrides.pop(get_db_session, None)
        loop.run_until_complete(engine.dispose())


@pytest.fixture
def client(session_factory) -> TestClient:
    return TestClient(app)


def run(factory, coro):
    return factory.loop.run_until_complete(coro)


def put(client: TestClient, path: Any, revision: str | None, user_id: str = TEST_USER_ID):
    return client.put(PURPOSE, json={"user_id": user_id, "revision": revision, "path": path})


def delete(client: TestClient, revision: str | None, user_id: str = TEST_USER_ID):
    return client.request("DELETE", PURPOSE, json={"user_id": user_id, "revision": revision})


def create(client: TestClient, path: Any = None) -> dict[str, Any]:
    response = put(client, path or a_path(), None)
    assert response.status_code == 200, response.text
    return response.json()


# ─── Auth ────────────────────────────────────────────────────────────


class TestAuth:
    @pytest.mark.parametrize(
        ("method", "url", "body"),
        [
            ("GET", PURPOSE, None),
            ("GET", SUMMARY, None),
            ("PUT", PURPOSE, {"user_id": "x", "revision": None, "path": a_path()}),
            ("DELETE", PURPOSE, {"user_id": "x", "revision": "r"}),
        ],
    )
    def test_anonymous_is_401_and_no_store(self, client, method, url, body):
        app.dependency_overrides.pop(get_current_account, None)
        response = client.request(method, url, json=body)
        assert response.status_code == 401
        assert response.headers["cache-control"] == "no-store"

    def test_a_real_token_for_a_member_without_intake_saves(self, client, session_factory):
        """Wires the real active-account dependency; no intake row exists."""
        app.dependency_overrides.pop(get_current_account, None)

        async def _seed() -> None:
            async with session_factory() as session:
                session.add(User(id="member-1", email="m@example.com"))
                await session.commit()

        run(session_factory, _seed())
        headers = {"Authorization": f"Bearer {create_access_token({'sub': 'member-1'})}"}

        empty = client.get(PURPOSE, headers=headers)
        assert empty.json() == {"user_id": "member-1", "revision": None, "path": None}
        saved = client.put(
            PURPOSE,
            headers=headers,
            json={"user_id": "member-1", "revision": None, "path": a_path()},
        )
        assert saved.status_code == 200, saved.text
        assert saved.json()["user_id"] == "member-1"

    def test_a_token_for_a_deleted_account_is_401(self, client):
        app.dependency_overrides.pop(get_current_account, None)
        headers = {"Authorization": f"Bearer {create_access_token({'sub': 'gone'})}"}
        assert client.get(PURPOSE, headers=headers).status_code == 401


# ─── Envelope and storage ─────────────────────────────────────────────


class TestEnvelope:
    def test_empty_get_is_200_with_nulls(self, client):
        response = client.get(PURPOSE)
        assert response.status_code == 200
        assert response.json() == {"user_id": TEST_USER_ID, "revision": None, "path": None}
        assert response.headers["cache-control"] == "no-store"

    def test_create_then_get_round_trips(self, client):
        path = a_path(reviewed(checkins=[checkin("2026-12-02")]), experiment())
        created = create(client, path)
        assert created["user_id"] == TEST_USER_ID
        assert created["path"] == path
        assert isinstance(created["revision"], str)

        fetched = client.get(PURPOSE).json()
        assert fetched == created

    def test_text_is_trimmed(self, client):
        created = create(client, a_path(experiment(value="  Care  ", action=" Ask\n")))
        assert created["path"]["experiments"][0]["value"] == "Care"
        assert created["path"]["experiments"][0]["action"] == "Ask"

    def test_every_write_gets_a_fresh_unpredictable_revision(self, client):
        first = create(client)["revision"]
        second = put(client, a_path(), first).json()["revision"]
        third = put(client, a_path(), second).json()["revision"]
        assert len({first, second, third}) == 3
        assert all(len(r) >= 20 and TEST_USER_ID not in r for r in (first, second, third))

    def test_the_path_is_encrypted_at_rest(self, client, session_factory):
        create(client, a_path(experiment(checkins=[checkin("2026-12-02", note=PRIVATE_TEXT)])))

        async def _raw() -> str:
            async with session_factory() as session:
                result = await session.execute(text("SELECT path FROM purpose_paths"))
                return result.scalar_one()

        raw = run(session_factory, _raw())
        assert PRIVATE_TEXT not in raw and "Listening" not in raw
        assert (
            json.loads(decrypt_value(raw))["experiments"][0]["checkins"][0]["note"] == PRIVATE_TEXT
        )

    def test_delete_clears_and_get_is_empty(self, client):
        revision = create(client)["revision"]
        response = delete(client, revision)
        assert response.status_code == 200
        assert response.json() == {"user_id": TEST_USER_ID, "revision": None, "path": None}
        assert response.headers["cache-control"] == "no-store"
        assert client.get(PURPOSE).json()["path"] is None


# ─── Conflicts ────────────────────────────────────────────────────────


class TestConflicts:
    def test_a_second_create_is_409_and_keeps_the_first(self, client):
        first = create(client, a_path(experiment(action="First action")))
        response = put(client, a_path(experiment(action="Second action")), None)
        assert response.status_code == 409
        assert response.headers["cache-control"] == "no-store"
        assert client.get(PURPOSE).json() == first

    def test_a_stale_revision_is_409(self, client):
        stale = create(client)["revision"]
        fresh = put(client, a_path(experiment(action="Newer")), stale).json()
        response = put(client, a_path(experiment(action="Older tab")), stale)
        assert response.status_code == 409
        assert client.get(PURPOSE).json() == fresh

    def test_an_update_with_no_stored_path_is_409(self, client):
        assert put(client, a_path(), "made-up").status_code == 409
        assert client.get(PURPOSE).json()["path"] is None

    def test_a_stale_delete_is_409(self, client):
        stale = create(client)["revision"]
        fresh = put(client, a_path(), stale).json()
        assert delete(client, stale).status_code == 409
        assert client.get(PURPOSE).json() == fresh

    def test_delete_then_recreate_leaves_old_tabs_stale(self, client):
        old = create(client)["revision"]
        assert delete(client, old).status_code == 200
        recreated = create(client)

        assert put(client, a_path(), old).status_code == 409
        assert delete(client, old).status_code == 409
        assert client.get(PURPOSE).json() == recreated

    def test_writing_after_delete_with_the_deleted_revision_is_409(self, client):
        old = create(client)["revision"]
        delete(client, old)
        assert put(client, a_path(), old).status_code == 409
        assert delete(client, old).status_code == 409

    @pytest.mark.parametrize("method", ["PUT", "DELETE"])
    def test_a_page_from_another_sign_in_is_409_even_with_the_right_revision(self, client, method):
        saved = create(client)
        if method == "PUT":
            response = put(client, a_path(experiment(action="x")), saved["revision"], "user-2")
        else:
            response = delete(client, saved["revision"], "user-2")
        assert response.status_code == 409
        assert "user-2" not in response.text and TEST_USER_ID not in response.text
        assert client.get(PURPOSE).json() == saved


class TestRaces:
    """Separate sessions on one file database, run concurrently."""

    def test_concurrent_creates_let_exactly_one_win(self, session_factory):
        async def _create(action: str) -> str | None:
            async with session_factory() as session:
                path = a_path(experiment(action=action))
                revision = await purpose_paths.write_purpose_path(session, TEST_USER_ID, None, path)
                await session.commit()
                return revision

        async def _race():
            return await asyncio.gather(*(_create(f"tab {i}") for i in range(4)))

        results = run(session_factory, _race())
        assert sum(r is not None for r in results) == 1

    def test_concurrent_updates_from_one_revision_let_exactly_one_win(self, session_factory):
        async def _seed() -> str:
            async with session_factory() as session:
                revision = await purpose_paths.write_purpose_path(
                    session, TEST_USER_ID, None, a_path()
                )
                await session.commit()
                assert revision is not None
                return revision

        base = run(session_factory, _seed())

        async def _update(action: str) -> str | None:
            async with session_factory() as session:
                path = a_path(experiment(action=action))
                revision = await purpose_paths.write_purpose_path(session, TEST_USER_ID, base, path)
                await session.commit()
                return revision

        async def _race():
            return await asyncio.gather(*(_update(f"tab {i}") for i in range(4)))

        results = run(session_factory, _race())
        winners = [r for r in results if r is not None]
        assert len(winners) == 1

        async def _stored():
            async with session_factory() as session:
                return await purpose_paths.get_purpose_path(session, TEST_USER_ID)

        assert run(session_factory, _stored()).revision == winners[0]


# ─── Isolation ────────────────────────────────────────────────────────


class TestIsolation:
    def test_accounts_never_see_or_touch_each_other(self, client):
        mine = create(client, a_path(experiment(action="Mine")))

        override_account(OTHER_USER_ID)
        assert client.get(PURPOSE).json() == {
            "user_id": OTHER_USER_ID,
            "revision": None,
            "path": None,
        }
        assert client.get(SUMMARY).json() == {"user_id": OTHER_USER_ID, "current": None}
        # The owner comes from auth, so naming another user cannot reach them.
        assert put(client, a_path(), mine["revision"], TEST_USER_ID).status_code == 409
        assert delete(client, mine["revision"], TEST_USER_ID).status_code == 409
        theirs = put(client, a_path(experiment(action="Theirs")), None, OTHER_USER_ID).json()
        assert theirs["user_id"] == OTHER_USER_ID

        override_account(TEST_USER_ID)
        assert client.get(PURPOSE).json() == mine


# ─── Summary ──────────────────────────────────────────────────────────


class TestSummary:
    def test_no_path_is_null(self, client):
        response = client.get(SUMMARY)
        assert response.json() == {"user_id": TEST_USER_ID, "current": None}
        assert response.headers["cache-control"] == "no-store"

    def test_open_latest_experiment(self, client):
        latest = experiment(
            direction="New direction",
            action="New action",
            cue="New cue",
            start_day="2026-12-15",
            review_day="2026-12-29",
            checkins=[checkin("2026-12-15", note=PRIVATE_TEXT), checkin("2026-12-17")],
        )
        create(client, a_path(reviewed(), latest))
        body = client.get(SUMMARY).json()
        assert body == {
            "user_id": TEST_USER_ID,
            "current": {
                "direction": "New direction",
                "action": "New action",
                "cue": "New cue",
                "review_day": "2026-12-29",
                "last_checkin_day": "2026-12-17",
                "decision": None,
            },
        }
        assert PRIVATE_TEXT not in json.dumps(body)

    def test_reviewed_latest_without_checkins(self, client):
        create(client, a_path(reviewed()))
        current = client.get(SUMMARY).json()["current"]
        assert current["decision"] == "adjust"
        assert current["last_checkin_day"] is None
        assert "Mornings" not in json.dumps(current)


# ─── Validation ───────────────────────────────────────────────────────


def _with(mutate) -> dict[str, Any]:
    path = a_path(reviewed(checkins=[checkin("2026-12-02")]), experiment())
    mutate(path)
    return path


def _set(index: int, **fields: Any):
    return lambda path: path["experiments"][index].update(fields)


INVALID_PATHS = {
    "no experiments": lambda p: p.update(experiments=[]),
    "53 experiments": lambda p: p.update(experiments=[reviewed()] * 52 + [experiment()]),
    "path extra field": lambda p: p.update(extra=1),
    "experiment extra field": _set(1, mood="good"),
    "missing field": lambda p: p["experiments"][1].pop("signal"),
    "missing nullable review": lambda p: p["experiments"][1].pop("review"),
    "blank value": _set(1, value="   "),
    "value too long": _set(1, value="x" * 81),
    "strength too long": _set(1, strength="x" * 81),
    "audience blank": _set(1, audience=""),
    "moment too long": _set(1, moment="x" * 601),
    "direction blank": _set(1, direction=" "),
    "action too long": _set(1, action="x" * 361),
    "cue blank": _set(1, cue=""),
    "fallback blank": _set(1, fallback=""),
    "signal too long": _set(1, signal="x" * 361),
    "minutes not offered": _set(1, minutes=10),
    "minutes as text": _set(1, minutes="5"),
    "impossible date": _set(1, start_day="2026-02-30"),
    "unpadded date": _set(1, start_day="2026-2-03"),
    "iso week date": _set(1, review_day="2026-W50-1"),
    "datetime not date": _set(1, review_day="2026-12-14T00:00:00"),
    "review_day before start_day": _set(1, review_day="2026-11-30"),
    "checkin before start_day": _set(1, checkins=[checkin("2026-11-30")]),
    "duplicate checkin days": _set(1, checkins=[checkin("2026-12-02"), checkin("2026-12-02")]),
    "checkins out of order": _set(1, checkins=[checkin("2026-12-03"), checkin("2026-12-02")]),
    "91 checkins": _set(
        1,
        start_day="2026-01-01",
        checkins=[checkin(f"2026-{m:02d}-{d:02d}") for m in range(1, 5) for d in range(1, 24)][:91],
    ),
    "checkin extra field": _set(1, checkins=[checkin("2026-12-02", mood=1)]),
    "checkin missing energy": lambda p: p["experiments"][0]["checkins"][0].pop("energy"),
    "checkin bad outcome": _set(1, checkins=[checkin("2026-12-02", outcome="done")]),
    "checkin bad energy": _set(1, checkins=[checkin("2026-12-02", energy="high")]),
    "checkin note too long": _set(1, checkins=[checkin("2026-12-02", note="x" * 601)]),
    "earlier experiment unreviewed": _set(0, review=None),
    "review bad decision": _set(
        0, review={"day": "2026-12-14", "decision": "drop", "learning": "x"}
    ),
    "review blank learning": _set(
        0, review={"day": "2026-12-14", "decision": "keep", "learning": " "}
    ),
    "review learning too long": _set(
        0, review={"day": "2026-12-14", "decision": "keep", "learning": "x" * 601}
    ),
    "review extra field": _set(
        0, review={"day": "2026-12-14", "decision": "keep", "learning": "x", "score": 3}
    ),
    "review before start_day": _set(
        0, review={"day": "2026-11-30", "decision": "keep", "learning": "x"}
    ),
    "review before a checkin": _set(
        0, review={"day": "2026-12-01", "decision": "keep", "learning": "x"}
    ),
}


class TestValidation:
    @pytest.mark.parametrize("case", sorted(INVALID_PATHS))
    def test_invalid_paths_are_422_and_nothing_is_written(self, client, case):
        response = put(client, _with(INVALID_PATHS[case]), None)
        assert response.status_code == 422, case
        assert response.headers["cache-control"] == "no-store"
        assert client.get(PURPOSE).json()["path"] is None

    def test_the_largest_valid_shape_is_accepted(self, client):
        days = [f"2026-{m:02d}-{d:02d}" for m in range(1, 5) for d in range(1, 24)][:90]
        last = experiment(
            start_day="2026-01-01",
            review_day="2026-01-01",
            moment="m" * 600,
            value="v" * 80,
            direction="d" * 360,
            checkins=[checkin(day, energy=None, note="n" * 600) for day in days],
        )
        path = a_path(*([reviewed()] * 51), last)
        assert put(client, path, None).status_code == 200

    def test_edge_dates_that_are_allowed(self, client):
        # Late check-in after review_day, review on the last check-in day,
        # review_day equal to start_day, and a leap day.
        path = a_path(
            reviewed(
                start_day="2028-02-29",
                review_day="2028-02-29",
                checkins=[checkin("2028-02-29"), checkin("2028-03-20")],
                review={"day": "2028-03-20", "decision": "release", "learning": "Done"},
            ),
            experiment(minutes=30, moment=""),
        )
        assert put(client, path, None).status_code == 200

    @pytest.mark.parametrize(
        "body",
        [
            {"revision": None, "path": a_path()},
            {"user_id": TEST_USER_ID, "path": a_path()},
            {"user_id": TEST_USER_ID, "revision": None},
            {"user_id": TEST_USER_ID, "revision": "", "path": a_path()},
            {"user_id": TEST_USER_ID, "revision": None, "path": a_path(), "owner": "x"},
        ],
    )
    def test_put_envelope_fields_are_required_and_closed(self, client, body):
        assert client.put(PURPOSE, json=body).status_code == 422

    @pytest.mark.parametrize(
        "body",
        [
            {"user_id": TEST_USER_ID},
            {"user_id": TEST_USER_ID, "revision": None},
            {"revision": "r"},
            {"user_id": TEST_USER_ID, "revision": "r", "path": None},
        ],
    )
    def test_delete_envelope_fields_are_required_and_closed(self, client, body):
        assert client.request("DELETE", PURPOSE, json=body).status_code == 422

    def test_a_refused_body_is_not_echoed_back(self, client):
        path = a_path(experiment(checkins=[checkin("2026-12-02", note=PRIVATE_TEXT + "x" * 600)]))
        response = put(client, path, None)
        assert response.status_code == 422
        assert PRIVATE_TEXT not in response.text
        assert all(set(error) == {"loc", "msg", "type"} for error in response.json()["detail"])

    def test_invalid_json_is_422_without_echo(self, client):
        response = client.put(
            PURPOSE, content=PRIVATE_TEXT.encode(), headers={"Content-Type": "application/json"}
        )
        assert response.status_code == 422
        assert PRIVATE_TEXT not in response.text

    def test_private_text_as_a_json_key_does_not_escape_through_error_location(self, client):
        path = a_path(experiment(**{PRIVATE_TEXT: "unrecognised field"}))
        response = put(client, path, None)
        assert response.status_code == 422
        assert PRIVATE_TEXT not in response.text
        assert response.headers["cache-control"] == "no-store"

    def test_validation_reads_no_clock(self, client):
        """Far past and far future days are equally fine."""
        path = a_path(
            reviewed(
                start_day="1999-01-01",
                review_day="1999-01-15",
                review={"day": "1999-01-15", "decision": "keep", "learning": "x"},
            ),
            experiment(start_day="2999-12-01", review_day="2999-12-31"),
        )
        assert put(client, path, None).status_code == 200
