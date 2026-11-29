import uuid
from dataclasses import dataclass
from datetime import date, timedelta

from sqlalchemy import and_, case, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import (
    Day, DayHallMeal, Hall, MealKind, MealType, Request, RequestItem, User,
    UserHall, UserMealDefault, UserRole,
)
from app.schemas.report import (
    DailyReportOut, HallPeriodReportOut, HallReportOut, MealReportOut,
    PeriodReportOut, TypeCountOut,
)


class _Accumulator:
    def __init__(self, type_ids: list[uuid.UUID]) -> None:
        self.by_type = {mk: {tid: 0 for tid in type_ids} for mk in MealKind}
        self.reserve = {mk: {tid: 0 for tid in type_ids} for mk in MealKind}
        self.total = {mk: 0 for mk in MealKind}
        self.reserve_total = {mk: 0 for mk in MealKind}

    def add(
        self, meal_kind: MealKind, type_id: uuid.UUID, count: int, reserve_count: int
    ) -> None:
        self.by_type[meal_kind][type_id] += count
        self.total[meal_kind] += count
        self.reserve[meal_kind][type_id] += reserve_count
        self.reserve_total[meal_kind] += reserve_count


async def _active_types(db: AsyncSession) -> list[MealType]:
    stmt = (
        select(MealType)
        .where(MealType.is_active.is_(True))
        .order_by(MealType.sort_order, MealType.name)
    )
    return list((await db.execute(stmt)).scalars().all())


async def _halls(db: AsyncSession, hall_id: uuid.UUID | None) -> list[Hall]:
    stmt = select(Hall).where(Hall.is_active.is_(True)).order_by(Hall.name)
    if hall_id is not None:
        stmt = stmt.where(Hall.id == hall_id)
    return list((await db.execute(stmt)).scalars().all())


def _iter_dates(start: date, end: date):
    current = start
    while current <= end:
        yield current
        current += timedelta(days=1)


async def _report_counts(
    db: AsyncSession, *, halls: list[Hall], type_ids: list[uuid.UUID], start: date, end: date,
):
    if not halls or not type_ids or end < start:
        return []

    members = (
        select(User.id.label("user_id"), UserHall.hall_id, User.default_meal_type_id)
        .join(UserHall, UserHall.user_id == User.id)
        .where(
            User.role == UserRole.eater,
            User.is_active.is_(True),
            UserHall.hall_id.in_([hall.id for hall in halls]),
        )
        .cte("report_members")
    )
    # Как в состоянии дня, достаточно подачи хотя бы в одном зале пользователя.
    served = (
        select(UserHall.user_id, Day.date.label("day_date"), DayHallMeal.meal_kind)
        .select_from(Day)
        .join(DayHallMeal, DayHallMeal.day_id == Day.id)
        .join(UserHall, UserHall.hall_id == DayHallMeal.hall_id)
        .where(
            Day.date.between(start, end),
            DayHallMeal.is_served.is_(True),
            UserHall.user_id.in_(select(members.c.user_id)),
        )
        .distinct()
        .subquery("served_meals")
    )
    # Даже пустая заявка заменяет настройки по умолчанию целиком.
    type_id = func.coalesce(
        case(
            (Request.id.is_not(None), Request.meal_type_id),
            else_=members.c.default_meal_type_id,
        ),
        type_ids[0],
    ).label("meal_type_id")
    stmt = (
        select(
            members.c.hall_id, served.c.day_date, served.c.meal_kind, type_id,
            func.count(), func.count().filter(RequestItem.is_reserve.is_(True)),
        )
        .select_from(members)
        .join(served, served.c.user_id == members.c.user_id)
        .outerjoin(Request, and_(
            Request.user_id == members.c.user_id, Request.date == served.c.day_date,
        ))
        .outerjoin(RequestItem, and_(
            RequestItem.request_id == Request.id,
            RequestItem.meal_kind == served.c.meal_kind,
        ))
        .outerjoin(UserMealDefault, and_(
            Request.id.is_(None),
            UserMealDefault.user_id == members.c.user_id,
            UserMealDefault.meal_kind == served.c.meal_kind,
        ))
        .where(
            type_id.in_(type_ids),
            or_(RequestItem.is_going.is_(True), UserMealDefault.is_going.is_(True)),
        )
        .group_by(members.c.hall_id, served.c.day_date, served.c.meal_kind, type_id)
    )
    return (await db.execute(stmt)).all()


async def _totals_by_hall(
    db: AsyncSession, *, halls: list[Hall], type_ids: list[uuid.UUID], start: date, end: date,
) -> dict[uuid.UUID, _Accumulator]:
    totals = {hall.id: _Accumulator(type_ids) for hall in halls}
    rows = await _report_counts(db, halls=halls, type_ids=type_ids, start=start, end=end)
    for hall_id, _, meal_kind, type_id, count, reserve_count in rows:
        totals[hall_id].add(meal_kind, type_id, count, reserve_count)
    return totals


def _meal_reports(types: list[MealType], acc: _Accumulator) -> list[MealReportOut]:
    meals: list[MealReportOut] = []
    for mk in MealKind:
        by_type = [
            TypeCountOut(meal_type_id=t.id, name=t.name, count=acc.by_type[mk][t.id])
            for t in types
        ]
        reserve_by_type = [
            TypeCountOut(meal_type_id=t.id, name=t.name, count=acc.reserve[mk][t.id])
            for t in types
        ]
        meals.append(
            MealReportOut(
                meal_kind=mk, by_type=by_type, reserve_by_type=reserve_by_type,
                total=acc.total[mk], reserve_total=acc.reserve_total[mk],
            )
        )
    return meals


async def build_daily_report(
    db: AsyncSession, *, on_date: date, hall_id: uuid.UUID | None = None
) -> DailyReportOut:
    types = await _active_types(db)
    type_ids = [t.id for t in types]
    halls = await _halls(db, hall_id)
    totals = await _totals_by_hall(
        db, halls=halls, type_ids=type_ids, start=on_date, end=on_date,
    )

    halls_out: list[HallReportOut] = []
    grand_total = grand_reserve = 0

    for hall in halls:
        meals = _meal_reports(types, totals[hall.id])
        day_total = sum(m.total for m in meals)
        day_reserve = sum(m.reserve_total for m in meals)
        grand_total += day_total
        grand_reserve += day_reserve
        halls_out.append(
            HallReportOut(hall_id=hall.id, hall_name=hall.name, meals=meals,
                          day_total=day_total, day_reserve_total=day_reserve)
        )

    return DailyReportOut(
        date=on_date, halls=halls_out,
        grand_total=grand_total, grand_reserve_total=grand_reserve,
    )


async def build_period_report(
    db: AsyncSession, *, start: date, end: date, hall_id: uuid.UUID | None = None
) -> PeriodReportOut:
    types = await _active_types(db)
    type_ids = [t.id for t in types]
    halls = await _halls(db, hall_id)
    totals = await _totals_by_hall(db, halls=halls, type_ids=type_ids, start=start, end=end)

    halls_out: list[HallPeriodReportOut] = []
    grand_total = grand_reserve = 0

    for hall in halls:
        meals = _meal_reports(types, totals[hall.id])
        period_total = sum(m.total for m in meals)
        period_reserve = sum(m.reserve_total for m in meals)
        grand_total += period_total
        grand_reserve += period_reserve
        halls_out.append(
            HallPeriodReportOut(hall_id=hall.id, hall_name=hall.name, meals=meals,
                                period_total=period_total, period_reserve_total=period_reserve)
        )

    return PeriodReportOut(
        date_from=start, date_to=end, halls=halls_out,
        grand_total=grand_total, grand_reserve_total=grand_reserve,
    )


@dataclass
class PeriodMatrix:
    types: list[MealType]
    dates: list[date]
    halls: list[Hall]
    counts: dict[date, dict[uuid.UUID, _Accumulator]]


async def build_period_matrix(
    db: AsyncSession, *, start: date, end: date, hall_id: uuid.UUID | None = None
) -> PeriodMatrix:
    types = await _active_types(db)
    type_ids = [t.id for t in types]
    dates = list(_iter_dates(start, end)) if end >= start else []
    halls = await _halls(db, hall_id)

    counts = {
        day_date: {hall.id: _Accumulator(type_ids) for hall in halls}
        for day_date in dates if halls
    }
    rows = await _report_counts(db, halls=halls, type_ids=type_ids, start=start, end=end)
    for hall_id, day_date, meal_kind, type_id, count, reserve_count in rows:
        counts[day_date][hall_id].add(meal_kind, type_id, count, reserve_count)

    return PeriodMatrix(types=types, dates=dates, halls=halls, counts=counts)
