import uuid
from collections import defaultdict

from ldap3.utils.conv import escape_filter_chars
from sqlalchemy import String, and_, any_, bindparam, delete, or_, select
from sqlalchemy.dialects.postgresql import ARRAY, insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import AuditLog, AuthSource, Hall, User, UserHall, UserRole
from app.repositories import users as users_repo
from app.schemas.hall_assignment import HallAssignmentRequest, HallAssignmentResult, HallAssignmentRow
from app.services import access, ldap as ldap_service


class AssignmentError(Exception):
    pass


async def plan_assignment(
    db: AsyncSession, payload: HallAssignmentRequest, *, actor_id: uuid.UUID | None = None,
) -> HallAssignmentResult:
    settings = ldap_service.get_ldap_settings()
    if not settings.enabled:
        raise AssignmentError("ldap_disabled")
    base_filter = settings.import_filter()
    if not base_filter:
        raise AssignmentError("ldap_sync_filter_missing")

    matches: dict[str, set[uuid.UUID]] = defaultdict(set)
    counts: list[int] = []
    lookups: dict[str, set[str]] = {}
    for rule in payload.rules:
        conditions = "".join(
            f"({condition.attribute}={escape_filter_chars(condition.value)})"
            for condition in rule.conditions
        )
        search_filter = f"(&{base_filter}{conditions})"
        if search_filter not in lookups:
            identities = await ldap_service.list_identities(search_filter)
            lookups[search_filter] = {identity.uid for identity in identities}
        uids = lookups[search_filter]
        counts.append(len(uids))
        for uid in uids:
            matches[uid].add(rule.hall_id)

    hall_ids = {rule.hall_id for rule in payload.rules}
    halls_query = select(Hall.id).where(Hall.id.in_(hall_ids), Hall.is_active.is_(True))
    if actor_id is not None:
        halls_query = halls_query.with_for_update(read=True)
    if set(await db.scalars(halls_query)) != hall_ids:
        raise AssignmentError("invalid_halls")

    result = HallAssignmentResult(assignments=[], conflicts=[], matched_by_rule=counts)
    if not matches:
        return result

    eligible = and_(
        User.auth_source == AuthSource.ldap,
        User.role == UserRole.eater,
        User.is_active.is_(True),
        User.ldap_uid == any_(bindparam("matching_uids", list(matches), type_=ARRAY(String))),
    )
    query = select(User.id, User.full_name, User.ldap_uid, User.role, User.is_active).where(
        eligible if actor_id is None else or_(eligible, User.id == actor_id),
    ).order_by(User.id)
    if actor_id is not None:
        query = query.with_for_update()
    users = (await db.execute(query)).all()
    if actor_id is not None:
        actor = next((row for row in users if row.id == actor_id), None)
        if actor is None or not actor.is_active or actor.role != UserRole.operator:
            raise access.AccessDenied()
        users = [row for row in users if row.id != actor_id]
    memberships = await users_repo.halls_by_user(db, [user.id for user in users])
    for user_id, full_name, uid, _, _ in users:
        current_halls = memberships.get(user_id, set())
        if current_halls and not payload.include_assigned:
            continue
        target_halls = matches[uid]
        if target_halls == current_halls:
            continue
        row = HallAssignmentRow(user_id=user_id, full_name=full_name, hall_ids=sorted(target_halls))
        if len(target_halls) == 1:
            result.assignments.append(row)
        else:
            result.conflicts.append(row)
    if len(result.assignments) + len(result.conflicts) > 2000:
        raise AssignmentError("assignment_too_large")
    return result


async def apply_assignment(
    db: AsyncSession, actor_id: uuid.UUID, payload: HallAssignmentRequest,
    expected: dict[uuid.UUID, uuid.UUID],
) -> HallAssignmentResult:
    result = await plan_assignment(db, payload, actor_id=actor_id)
    assignments = {row.user_id: row.hall_ids[0] for row in result.assignments}
    if result.conflicts or assignments != expected:
        raise AssignmentError("assignment_changed")

    await db.execute(delete(UserHall).where(UserHall.user_id.in_(assignments)))
    await db.execute(insert(UserHall).values([
        {"user_id": user_id, "hall_id": hall_id} for user_id, hall_id in assignments.items()
    ]))
    await db.execute(insert(AuditLog).values([
        {
            "user_id": actor_id, "action": "ldap_hall_assignment", "entity_type": "user",
            "entity_id": str(user_id), "details": {"hall_id": str(hall_id)},
        }
        for user_id, hall_id in assignments.items()
    ]))
    return result
