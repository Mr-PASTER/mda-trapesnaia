import pytest

from app.models import Hall, MealKind, MealType, User, UserRole
from app.services import defaults, users


async def _ctx(db_session):
    actor = User(login="op", password_hash="x", full_name="Op", role=UserRole.operator)
    hall = Hall(name="Зал №1")
    mt = MealType(name="Мясо", sort_order=1)
    db_session.add_all([actor, hall, mt])
    await db_session.flush()
    return actor, hall, mt


async def test_create_eater_has_no_hall_and_can_be_assigned_later(db_session):
    actor, hall, mt = await _ctx(db_session)
    with pytest.raises(users.InvalidHalls):
        await users.create_user(
            db_session, actor_id=actor.id, login="ivan", password="p",
            full_name="Иван", role=UserRole.eater, hall_ids=[hall.id],
        )
    u = await users.create_user(
        db_session, actor_id=actor.id, login="ivan", password="p",
        full_name="Иван", role=UserRole.eater, hall_ids=[],
        default_meal_type_id=mt.id,
    )
    assert u.login == "ivan"
    assert await users.repo.hall_ids_of(db_session, u.id) == set()
    assert (await defaults.get_defaults(db_session, u)).meals == dict.fromkeys(MealKind, False)
    await users.set_halls(db_session, actor_id=actor.id, user_id=u.id, hall_ids=[hall.id])
    assert await users.repo.hall_ids_of(db_session, u.id) == {hall.id}
    assert (await defaults.get_defaults(db_session, u)).meals == dict.fromkeys(MealKind, False)
    await users.set_halls(db_session, actor_id=actor.id, user_id=u.id, hall_ids=[])
    assert await users.repo.hall_ids_of(db_session, u.id) == set()


async def test_duplicate_login(db_session):
    actor, hall, mt = await _ctx(db_session)
    await users.create_user(
        db_session, actor_id=actor.id, login="ivan", password="p",
        full_name="Иван", role=UserRole.eater, hall_ids=[],
    )
    with pytest.raises(users.LoginAlreadyExists):
        await users.create_user(
            db_session, actor_id=actor.id, login="IVAN", password="p",
            full_name="Иван 2", role=UserRole.eater, hall_ids=[],
        )


async def test_set_halls_and_soft_hard_delete(db_session):
    actor, hall, mt = await _ctx(db_session)
    u = await users.create_user(
        db_session, actor_id=actor.id, login="ivan", password="p",
        full_name="Иван", role=UserRole.eater, hall_ids=[],
    )
    await users.deactivate_user(db_session, actor_id=actor.id, user_id=u.id)
    assert u.is_active is False
    await users.hard_delete_user(db_session, actor_id=actor.id, user_id=u.id)
    assert await users.repo.get_by_id(db_session, u.id) is None


@pytest.mark.parametrize("new_role", [UserRole.operator, UserRole.accountant])
async def test_role_change_without_halls_clears_them(db_session, new_role):
    actor, hall, mt = await _ctx(db_session)
    eater = await users.create_user(
        db_session, actor_id=actor.id, login="ivan", password="p",
        full_name="Иван", role=UserRole.eater, hall_ids=[],
    )
    await users.set_halls(db_session, actor_id=actor.id, user_id=eater.id, hall_ids=[hall.id])

    updated = await users.update_user(
        db_session, actor_id=actor.id, user_id=eater.id, role=new_role,
    )

    assert updated.role == new_role
    assert await users.repo.hall_ids_of(db_session, eater.id) == set()


async def test_admin_to_eater_keeps_single_hall(db_session):
    actor, hall_a, mt = await _ctx(db_session)
    hall_b = Hall(name="Зал №2")
    db_session.add(hall_b)
    await db_session.flush()
    user = await users.create_user(
        db_session, actor_id=actor.id, login="boss", password="p",
        full_name="Босс", role=UserRole.admin, hall_ids=[],
    )
    await users.set_halls(db_session, actor_id=actor.id, user_id=user.id, hall_ids=[hall_a.id, hall_b.id])

    await users.update_user(
        db_session, actor_id=actor.id, user_id=user.id, role=UserRole.eater,
    )

    remaining = await users.repo.hall_ids_of(db_session, user.id)
    assert len(remaining) == 1
    assert remaining <= {hall_a.id, hall_b.id}


async def test_admin_can_have_no_halls(db_session):
    actor, hall, _ = await _ctx(db_session)
    user = await users.create_user(
        db_session, actor_id=actor.id, login="acc", password="p",
        full_name="Бух", role=UserRole.accountant, hall_ids=[],
    )

    updated = await users.update_user(
        db_session, actor_id=actor.id, user_id=user.id, role=UserRole.admin,
    )
    assert updated.role == UserRole.admin
    assert await users.repo.hall_ids_of(db_session, user.id) == set()

    await users.set_halls(db_session, actor_id=actor.id, user_id=user.id, hall_ids=[hall.id])
    await users.set_halls(db_session, actor_id=actor.id, user_id=user.id, hall_ids=[])
    assert await users.repo.hall_ids_of(db_session, user.id) == set()
