import pytest
from sqlalchemy import select

from app.core.security import hash_password
from app.models import AuditLog, AuthSource, Hall, MealKind, User, UserHall, UserMealDefault, UserRole
from app.services import ldap as ldap_service

BULK = "/api/v1/admin/users/bulk-settings"
HEADERS = {"X-Device-Fingerprint": "bulk-test"}


@pytest.fixture
async def members(db_session):
    first = Hall(name="Первый зал")
    second = Hall(name="Второй зал")
    operator = User(
        login="operator", full_name="Оператор", role=UserRole.operator,
        password_hash=hash_password("synthetic"),
    )
    admin = User(
        login="admin", full_name="Администратор", role=UserRole.admin,
        password_hash=hash_password("synthetic"),
    )
    local = User(login="local", full_name="Первый", role=UserRole.eater)
    ldap = User(
        login="ldap", full_name="Второй", role=UserRole.eater,
        auth_source=AuthSource.ldap, ldap_uid="stable-uid",
    )
    db_session.add_all([first, second, operator, admin, local, ldap])
    await db_session.flush()
    db_session.add_all([
        UserHall(user_id=admin.id, hall_id=first.id),
        UserHall(user_id=local.id, hall_id=first.id),
        UserHall(user_id=ldap.id, hall_id=second.id),
        UserMealDefault(user_id=local.id, meal_kind=MealKind.lunch, is_going=True),
    ])
    await db_session.commit()
    return first, second, local, ldap


async def login(client, role):
    response = await client.post(
        "/api/v1/auth/login", headers=HEADERS, json={"login": role, "password": "synthetic"},
    )
    assert response.status_code == 200


async def test_operator_previews_and_applies_one_batch(client, db_session, members):
    first, second, local, ldap = members
    await login(client, "operator")
    payload = {
        "user_ids": [str(local.id), str(ldap.id), str(local.id)],
        "settings": {
            "role": "admin", "hall_ids": [str(first.id), str(second.id)],
            "meals": {"breakfast": True},
        },
    }
    preview = await client.post(BULK, headers=HEADERS, json=payload)
    assert preview.json() == {
        "changed_ids": [str(local.id), str(ldap.id)], "issues": [], "applied": False,
    }
    await db_session.refresh(local)
    assert local.role == UserRole.eater

    applied = await client.put(BULK, headers=HEADERS, json=payload)
    assert applied.status_code == 200
    assert applied.json()["applied"]
    await db_session.refresh(local)
    await db_session.refresh(ldap)
    assert local.role == ldap.role == UserRole.admin
    halls = set((await db_session.execute(
        select(UserHall.hall_id).where(UserHall.user_id == local.id)
    )).scalars())
    assert halls == {first.id, second.id}
    meal_kinds = set((await db_session.execute(
        select(UserMealDefault.meal_kind).where(
            UserMealDefault.user_id == local.id, UserMealDefault.is_going.is_(True),
        )
    )).scalars())
    assert meal_kinds == {MealKind.breakfast, MealKind.lunch}
    audited = set((await db_session.scalars(
        select(AuditLog.entity_id).where(AuditLog.action == "bulk_settings")
    )).all())
    assert audited == {str(local.id), str(ldap.id)}


async def test_admin_cannot_apply_any_change_when_one_user_is_outside_scope(client, db_session, members):
    _, _, local, ldap = members
    await login(client, "admin")
    payload = {
        "user_ids": [str(local.id), str(ldap.id)],
        "settings": {"meals": {"lunch": False}},
    }
    response = await client.put(BULK, headers=HEADERS, json=payload)
    assert response.status_code == 200
    assert not response.json()["applied"]
    assert response.json()["issues"] == [{"user_id": str(ldap.id), "code": "outside_scope"}]
    row = await db_session.get(UserMealDefault, (local.id, MealKind.lunch))
    assert row.is_going

    payload["settings"] = {"is_active": False}
    response = await client.put(BULK, headers=HEADERS, json=payload)
    assert response.status_code == 403


async def test_ldap_identity_mismatch_blocks_entire_batch(client, db_session, members, monkeypatch):
    _, _, local, ldap = members
    local.is_active = ldap.is_active = False
    await db_session.commit()
    await login(client, "operator")

    async def mismatched(login, uid):
        assert (login, uid) == ("ldap", "stable-uid")
        return False

    monkeypatch.setattr(ldap_service, "matches_identity", mismatched)
    response = await client.put(BULK, headers=HEADERS, json={
        "user_ids": [str(local.id), str(ldap.id)], "settings": {"is_active": True},
    })
    assert response.json()["issues"] == [{"user_id": str(ldap.id), "code": "ldap_identity_mismatch"}]
    await db_session.refresh(local)
    assert not local.is_active
