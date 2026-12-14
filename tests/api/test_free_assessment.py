"""Tests for the free assessment summary and answer save (#343).

The contract: any signed-in member, free plan included, gets a
deterministic summary of their Discover answers with no plan gate, LLM,
ledger or report row. Answers reach the profile only through an explicit
save, which merges into what is saved, names the account the page loaded
with, and never creates or clears anything else.
"""

from __future__ import annotations

from collections.abc import AsyncGenerator, Iterator
from datetime import date

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

import alchymine.db.models  # noqa: F401 (registers the models with metadata)
from alchymine.api.auth import get_current_account
from alchymine.api.deps import get_db_session
from alchymine.api.main import app
from alchymine.db.models import IntakeData, Report, User
from alchymine.engine.personality import score_big_five

from .conftest import TEST_USER_ID, override_account

SUMMARY = "/api/v1/assessment/summary"
ANSWERS = "/api/v1/assessment/answers"


def all_answers(value: int = 3, **overrides: int) -> dict[str, int]:
    """Every Discover question, as the assessment page sends them."""
    ids = [f"bf_{t}{i}" for t in "eacno" for i in range(1, 5)]
    ids += ["att_closeness", "att_abandonment", "att_trust", "att_self_reliance"]
    ids += [f"risk_{i}" for i in range(1, 4)] + [f"enn_{i}" for i in range(1, 10)]
    ids += [f"kegan_{i}" for i in range(1, 6)]
    ids += [
        f"guil_{c}{i}" for c in ("flu", "flex", "orig", "elab", "sens", "redef") for i in (1, 2, 3)
    ]
    ids += [f"guil_conv{i}" for i in range(1, 9)]
    return {**{qid: value for qid in ids}, **overrides}


HIGH_STRESS = {"bf_n1": 5, "bf_n2": 1, "bf_n3": 5, "bf_n4": 1}


@pytest.fixture
def session_factory(
    tmp_path, api_db_loop, init_sqlite_schema
) -> Iterator[async_sessionmaker[AsyncSession]]:
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'free.db'}")
    loop = api_db_loop
    loop.run_until_complete(init_sqlite_schema(engine))
    factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)

    async def _override_session() -> AsyncGenerator[AsyncSession, None]:
        async with factory() as session:
            yield session

    app.dependency_overrides[get_db_session] = _override_session
    factory.loop = loop  # type: ignore[attr-defined]
    try:
        yield factory
    finally:
        app.dependency_overrides.pop(get_db_session, None)
        loop.run_until_complete(engine.dispose())


@pytest.fixture
def client(session_factory) -> TestClient:
    # Invited accounts start free: everything here must work without a paid plan.
    override_account(TEST_USER_ID, plan="free")
    return TestClient(app)


def run(factory, coro):
    return factory.loop.run_until_complete(coro)


def seed(factory, *, with_intake: bool = True, saved: dict | None = None) -> None:
    async def _seed() -> None:
        async with factory() as session:
            session.add(User(id=TEST_USER_ID, email="t@example.com"))
            if with_intake:
                session.add(
                    IntakeData(
                        user_id=TEST_USER_ID,
                        full_name="Test Person",
                        birth_date=date(1990, 1, 1),
                        birth_city="Toronto",
                        intention="career",
                        intentions=["career", "health"],
                        assessment_responses=saved,
                    )
                )
            await session.commit()

    run(factory, _seed())


def stored_intake(factory) -> IntakeData | None:
    async def _read() -> IntakeData | None:
        async with factory() as session:
            return (
                await session.execute(select(IntakeData).where(IntakeData.user_id == TEST_USER_ID))
            ).scalar_one_or_none()

    return run(factory, _read())


class TestSummary:
    def test_free_member_gets_summary_without_storing_anything(self, client, session_factory):
        answers = all_answers(4)
        response = client.post(SUMMARY, json={"responses": answers})

        assert response.status_code == 200, response.text
        assert response.headers["cache-control"] == "no-store"
        body = response.json()
        bf = {k: v for k, v in answers.items() if k.startswith("bf_")}
        assert body["big_five"] == score_big_five(bf).model_dump()
        assert body["attachment_style"]
        assert body["risk_tolerance"] == "aggressive"
        assert len(body["creative_strengths"]) == 3
        assert body["perspective"]["name"] and body["perspective"]["description"]

        async def _counts() -> tuple[int, int]:
            async with session_factory() as session:
                reports = await session.scalar(select(func.count()).select_from(Report))
                intakes = await session.scalar(select(func.count()).select_from(IntakeData))
                return reports or 0, intakes or 0

        assert run(session_factory, _counts()) == (0, 0)

    def test_same_answers_same_summary(self, client):
        first = client.post(SUMMARY, json={"responses": all_answers(2)}).json()
        assert client.post(SUMMARY, json={"responses": all_answers(2)}).json() == first

    def test_reflection_items_neither_assign_a_type_nor_change_the_suggested_step(self, client):
        answers = all_answers(3)
        scored = {k: v for k, v in answers.items() if not k.startswith("enn_")}
        expected = client.post(SUMMARY, json={"responses": scored})
        assert expected.status_code == 200
        answers.update(enn_4=5, enn_2=1)
        result = client.post(SUMMARY, json={"responses": answers})
        assert result.status_code == 200
        assert result.json() == expected.json()

    @pytest.mark.parametrize(
        ("answers", "step"),
        [(all_answers(3), "purpose"), (all_answers(3, **HIGH_STRESS), "practice")],
    )
    def test_next_step_follows_the_answers(self, client, answers, step):
        assert client.post(SUMMARY, json={"responses": answers}).json()["next_step"] == step

    def test_optional_sections_are_null_when_their_answers_are_missing(self, client):
        answers = {k: v for k, v in all_answers(3).items() if k.startswith("bf_")}
        body = client.post(SUMMARY, json={"responses": answers}).json()
        assert body["attachment_style"] is None
        assert body["risk_tolerance"] is None
        assert body["perspective"] is None
        assert body["creative_strengths"] == []

    def test_missing_personality_answers_is_a_plain_422(self, client):
        answers = all_answers(3)
        del answers["bf_e1"]
        response = client.post(SUMMARY, json={"responses": answers})
        assert response.status_code == 422
        assert "bf_e1" not in response.text

    def test_partial_creative_section_does_not_invent_strengths(self, client):
        answers = all_answers()
        del answers["guil_conv8"]
        response = client.post(SUMMARY, json={"responses": answers})
        assert response.status_code == 200
        assert response.json()["creative_strengths"] == []

    @pytest.mark.parametrize(
        "bad",
        [{"bf_e1": 6}, {"bf_e1": 0}, {"bf_e1": "4"}, {"bf_e1": True}, {"secret_note": 3}],
    )
    def test_invalid_answers_are_refused_without_echo(self, client, bad):
        response = client.post(SUMMARY, json={"responses": {**all_answers(3), **bad}})
        assert response.status_code == 422
        assert response.headers["cache-control"] == "no-store"
        assert "secret_note" not in response.text

    @pytest.mark.parametrize(
        ("method", "url", "body"),
        [
            ("POST", SUMMARY, {"responses": {"bf_e1": 3}}),
            ("PUT", ANSWERS, {"user_id": TEST_USER_ID, "responses": {"bf_e1": 3}}),
        ],
    )
    def test_anonymous_is_401_and_no_store(self, client, method, url, body):
        app.dependency_overrides.pop(get_current_account, None)
        response = client.request(method, url, json=body)
        assert response.status_code == 401
        assert response.headers["cache-control"] == "no-store"


class TestSaveAnswers:
    def test_encrypted_answers_can_replace_a_legacy_object(self, client, session_factory):
        seed(session_factory)

        async def replace_legacy():
            async with session_factory() as session:
                await session.execute(
                    text("UPDATE intake_data SET assessment_responses = :legacy"),
                    {"legacy": '{"dna_collab_1": 5}'},
                )
                await session.commit()

        async def read_raw():
            async with session_factory() as session:
                return await session.scalar(text("SELECT assessment_responses FROM intake_data"))

        run(session_factory, replace_legacy())
        assert stored_intake(session_factory).assessment_responses == {"dna_collab_1": 5}
        payload = {"user_id": TEST_USER_ID, "responses": {"risk_1": 3}}
        assert client.put(ANSWERS, json=payload).status_code == 200
        raw = run(session_factory, read_raw())
        assert "gAAAAA" in raw and "risk_1" not in raw and "dna_collab_1" not in raw
        assert stored_intake(session_factory).assessment_responses == {
            "dna_collab_1": 5,
            "risk_1": 3,
        }

    def test_unknown_id_with_known_prefix_cannot_expand_the_profile(self, client, session_factory):
        seed(session_factory)
        payload = {"user_id": TEST_USER_ID, "responses": {"bf_private_note": 1}}
        response = client.put(ANSWERS, json=payload)
        assert response.status_code == 422
        assert "private_note" not in response.text
        assert stored_intake(session_factory).assessment_responses is None

    def test_save_merges_and_keeps_every_other_field(self, client, session_factory):
        seed(session_factory, saved={"dna_structure_1": 4, "bf_e1": 1})

        response = client.put(ANSWERS, json={"user_id": TEST_USER_ID, "responses": all_answers(5)})

        assert response.status_code == 200, response.text
        assert response.headers["cache-control"] == "no-store"
        assert response.json() == {"user_id": TEST_USER_ID, "saved": len(all_answers())}
        intake = stored_intake(session_factory)
        assert intake is not None
        assert intake.assessment_responses == {"dna_structure_1": 4, **all_answers(5)}
        assert intake.full_name == "Test Person"
        assert intake.birth_city == "Toronto"
        assert intake.intentions == ["career", "health"]

    def test_a_different_sign_in_is_refused_and_nothing_changes(self, client, session_factory):
        seed(session_factory, saved={"bf_e1": 1})

        response = client.put(ANSWERS, json={"user_id": "user-2", "responses": all_answers(5)})

        assert response.status_code == 409
        assert "different sign-in" in response.json()["detail"]
        assert stored_intake(session_factory).assessment_responses == {"bf_e1": 1}

    def test_without_saved_details_nothing_is_created(self, client, session_factory):
        seed(session_factory, with_intake=False)

        response = client.put(ANSWERS, json={"user_id": TEST_USER_ID, "responses": all_answers(3)})

        assert response.status_code == 404
        assert stored_intake(session_factory) is None

    def test_invalid_save_is_refused_without_echo(self, client, session_factory):
        seed(session_factory, saved={"bf_e1": 1})
        response = client.put(
            ANSWERS,
            json={"user_id": TEST_USER_ID, "responses": {"note_private": 3}, "extra": "x"},
        )
        assert response.status_code == 422
        assert "note_private" not in response.text
        assert stored_intake(session_factory).assessment_responses == {"bf_e1": 1}
