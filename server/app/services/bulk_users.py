import asyncio
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone

from sqlalchemy import delete, select, true, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.integrations.ldap import LdapUnavailable
from app.models import (
    AuditLog, AuthSource, Hall, MealKind, MealType, User, UserHall, UserMealDefault,
    UserRole, UserSession,
)
from app.repositories import users as users_repo
from app.schemas.bulk_user import BulkUserIssue, BulkUserRequest, BulkUserResult, BulkUserSettings
from app.services import access, ldap as ldap_service, users


@dataclass
class _Changes:
    users: list[uuid.UUID] = field(default_factory=list)
    halls: list[uuid.UUID] = field(default_factory=list)
    sessions: list[uuid.UUID] = field(default_factory=list)
    meals: list[dict] = field(default_factory=list)


async def _check_ldap(targets: list[User]) -> list[BulkUserIssue]:
    limit = asyncio.Semaphore(8)

    async def check(user: User) -> BulkUserIssue | None:
        if not user.ldap_uid:
            return BulkUserIssue(user_id=user.id, code="ldap_identity_mismatch")
        async with limit:
            try:
                matches = await ldap_service.matches_identity(user.login, user.ldap_uid)
            except LdapUnavailable:
                return BulkUserIssue(user_id=user.id, code="ldap_unavailable")
        return None if matches else BulkUserIssue(user_id=user.id, code="ldap_identity_mismatch")

    return [issue for issue in await asyncio.gather(*(check(user) for user in targets)) if issue]


async def apply_or_preview(
    db: AsyncSession, *, actor_id: uuid.UUID, payload: BulkUserRequest, apply: bool,
) -> BulkUserResult:
    user_ids = list(dict.fromkeys(payload.user_ids))
    query = select(User).where(User.id.in_({*user_ids, actor_id})).order_by(User.id)
    if apply:
        query = query.with_for_update()
    selected = {
        user.id: user for user in
        (await db.scalars(query.execution_options(populate_existing=True))).all()
    }
    actor = selected.get(actor_id)
    if not actor or not actor.is_active or actor.role not in (UserRole.admin, UserRole.operator):
        raise access.AccessDenied()

    settings = payload.settings
    fields = settings.model_dump(exclude_none=True, exclude={"hall_ids", "meals"})
    if actor.role == UserRole.admin and (
        settings.hall_ids is not None or settings.role is not None or settings.is_active is not None
    ):
        raise access.AccessDenied()

    result = BulkUserResult()
    if settings.default_meal_type_id is not None:
        type_query = select(MealType.id).where(
            MealType.id == settings.default_meal_type_id, MealType.is_active.is_(True),
        )
        if apply:
            type_query = type_query.with_for_update(read=True)
        if await db.scalar(type_query) is None:
            result.issues.append(BulkUserIssue(code="invalid_meal_type"))

    if settings.hall_ids:
        halls_query = select(Hall.id).where(Hall.id.in_(settings.hall_ids), Hall.is_active.is_(True))
        if apply:
            halls_query = halls_query.with_for_update(read=True)
        if set(await db.scalars(halls_query)) != settings.hall_ids:
            result.issues.append(BulkUserIssue(code="invalid_halls"))

    hall_memberships = await users_repo.halls_by_user(db, selected.keys())
    meal_defaults: dict[tuple[uuid.UUID, MealKind], bool] = {}
    if settings.meals:
        rows = await db.execute(
            select(UserMealDefault.user_id, UserMealDefault.meal_kind, UserMealDefault.is_going)
            .where(UserMealDefault.user_id.in_(user_ids), UserMealDefault.meal_kind.in_(settings.meals))
        )
        meal_defaults = {(user_id, kind): going for user_id, kind, going in rows}

    changes = _Changes()
    ldap_targets: list[User] = []
    actor_halls = hall_memberships.get(actor.id, set())
    for user_id in user_ids:
        user = selected.get(user_id)
        current_halls = hall_memberships.get(user_id, set())
        if actor.role == UserRole.admin and (
            not user or user.role != UserRole.eater or not user.is_active or
            not (current_halls & actor_halls)
        ):
            result.issues.append(BulkUserIssue(user_id=user_id, code="outside_scope"))
            continue
        if user is None:
            result.issues.append(BulkUserIssue(user_id=user_id, code="user_not_found"))
            continue
        role = settings.role or user.role
        if user_id == actor_id and (role != actor.role or settings.is_active is False):
            result.issues.append(BulkUserIssue(user_id=user_id, code="own_operator"))
            continue
        hall_ids = current_halls if settings.hall_ids is None else settings.hall_ids
        if settings.role is not None or settings.hall_ids is not None:
            try:
                users.validate_halls(role, list(hall_ids))
            except users.InvalidHalls:
                result.issues.append(BulkUserIssue(user_id=user_id, code="role_halls_mismatch"))
                continue
        status_changed = settings.is_active is not None and settings.is_active != user.is_active
        if status_changed and settings.is_active and user.auth_source == AuthSource.ldap:
            ldap_targets.append(user)
        changed_meals = [
            {"user_id": user_id, "meal_kind": kind, "is_going": going}
            for kind, going in settings.meals.items()
            if meal_defaults.get((user_id, kind), False) != going
        ]
        scalar_changed = any(getattr(user, name) != value for name, value in fields.items())
        halls_changed = hall_ids != current_halls
        if scalar_changed:
            changes.users.append(user_id)
        if halls_changed:
            changes.halls.append(user_id)
        if status_changed or role != user.role:
            changes.sessions.append(user_id)
        changes.meals.extend(changed_meals)
        if scalar_changed or halls_changed or changed_meals:
            result.changed_ids.append(user_id)

    if not result.issues:
        result.issues.extend(await _check_ldap(ldap_targets))
    if apply and not result.issues:
        await _save(db, actor_id, settings, fields, changes, result.changed_ids)
        result.applied = True
    return result


async def _save(
    db: AsyncSession, actor_id: uuid.UUID, settings: BulkUserSettings, fields: dict,
    changes: _Changes, changed_ids: list[uuid.UUID],
) -> None:
    if changes.users:
        await db.execute(
            update(User).where(User.id.in_(changes.users)).values(**fields)
        )
    if changes.halls:
        assert settings.hall_ids is not None
        await db.execute(delete(UserHall).where(
            UserHall.user_id.in_(changes.halls), UserHall.hall_id.not_in(settings.hall_ids),
        ))
        if settings.hall_ids:
            rows = select(User.id, Hall.id).select_from(User).join(Hall, true()).where(
                User.id.in_(changes.halls), Hall.id.in_(settings.hall_ids),
            )
            await db.execute(
                insert(UserHall).from_select(["user_id", "hall_id"], rows).on_conflict_do_nothing()
            )
    if changes.meals:
        stmt = insert(UserMealDefault).values(changes.meals)
        await db.execute(stmt.on_conflict_do_update(
            index_elements=[UserMealDefault.user_id, UserMealDefault.meal_kind],
            set_={"is_going": stmt.excluded.is_going},
        ))
    if changes.sessions:
        await db.execute(
            update(UserSession)
            .where(UserSession.user_id.in_(changes.sessions), UserSession.revoked_at.is_(None))
            .values(revoked_at=datetime.now(timezone.utc))
        )
    if changed_ids:
        details = settings.model_dump(mode="json", exclude_none=True, exclude_defaults=True)
        await db.execute(insert(AuditLog).values([
            {
                "user_id": actor_id, "action": "bulk_settings", "entity_type": "user",
                "entity_id": str(user_id), "details": details,
            }
            for user_id in changed_ids
        ]))
