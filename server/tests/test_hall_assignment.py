from types import SimpleNamespace

import pytest

from app.core.security import hash_password
from app.integrations.ldap import LdapIdentity
from app.models import AuthSource, Hall, User, UserHall, UserRole
from app.repositories import users as users_repo
from app.services import ldap as ldap_service

PATH = "/api/v1/operator/hall-assignment"
HEADERS = {"X-Device-Fingerprint": "hall-assignment"}


@pytest.fixture
async def directory(client, db_session, monkeypatch):
    first = Hall(name="Первый")
    second = Hall(name="Второй")
    operator = User(
        login="operator", full_name="Оператор", role=UserRole.operator,
        password_hash=hash_password("synthetic"),
    )
    person = User(
        login="person", full_name="Питающийся", role=UserRole.eater,
        auth_source=AuthSource.ldap, ldap_uid="person-uid",
    )
    assigned = User(
        login="assigned", full_name="Уже назначен", role=UserRole.eater,
        auth_source=AuthSource.ldap, ldap_uid="assigned-uid",
    )
    db_session.add_all([first, second, operator, person, assigned])
    await db_session.flush()
    db_session.add(UserHall(user_id=assigned.id, hall_id=second.id))
    await db_session.commit()

    monkeypatch.setattr(ldap_service, "get_ldap_settings", lambda: SimpleNamespace(
        enabled=True, import_filter=lambda: "(uid=*)",
    ))
    filters = []

    async def search(search_filter):
        filters.append(search_filter)
        return [
            LdapIdentity("person-uid", "uid=sample", "person", "Sample"),
            LdapIdentity("assigned-uid", "uid=other", "assigned", "Sample"),
        ]

    monkeypatch.setattr(ldap_service, "list_identities", search)
    login = await client.post("/api/v1/auth/login", headers=HEADERS, json={
        "login": "operator", "password": "synthetic",
    })
    assert login.status_code == 200
    return first, second, person, assigned, filters


def rule(hall):
    return {
        "hall_id": str(hall.id),
        "conditions": [{"attribute": "course", "value": "2"}, {"attribute": "status", "value": "group*"}],
    }


async def test_assigns_only_unassigned_users_and_requires_current_preview(client, db_session, directory):
    first, second, person, assigned, filters = directory
    payload = {"rules": [rule(first)]}
    preview = await client.post(PATH, headers=HEADERS, json=payload)
    assert preview.status_code == 200
    assert filters == [r"(&(uid=*)(course=2)(status=group\2a))"]
    assert preview.json()["assignments"] == [{
        "user_id": str(person.id), "full_name": person.full_name, "hall_ids": [str(first.id)],
    }]
    assert await users_repo.hall_ids_of(db_session, person.id) == set()

    stale = await client.put(PATH, headers=HEADERS, json={
        **payload, "expected": {str(person.id): str(second.id)},
    })
    assert stale.status_code == 409
    assert await users_repo.hall_ids_of(db_session, person.id) == set()

    saved = await client.put(PATH, headers=HEADERS, json={
        **payload, "expected": {str(person.id): str(first.id)},
    })
    assert saved.status_code == 200
    assert await users_repo.hall_ids_of(db_session, person.id) == {first.id}
    assert await users_repo.hall_ids_of(db_session, assigned.id) == {second.id}


async def test_conflicting_rules_block_assignment(client, db_session, directory):
    first, second, person, _, _ = directory
    payload = {"rules": [rule(first), rule(second)]}
    preview = await client.post(PATH, headers=HEADERS, json=payload)
    assert preview.status_code == 200
    assert not preview.json()["assignments"]
    assert preview.json()["conflicts"][0]["user_id"] == str(person.id)

    saved = await client.put(PATH, headers=HEADERS, json={
        **payload, "expected": {str(person.id): str(first.id)},
    })
    assert saved.status_code == 409
    assert await users_repo.hall_ids_of(db_session, person.id) == set()
