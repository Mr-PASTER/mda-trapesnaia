import datetime as dt

from sqlalchemy import select

from app.models import (
    Day, DayHallMeal, Hall, MealKind, MealType, Request, RequestItem, User, UserHall,
    UserMealDefault, UserRole,
)
from app.services import reports


async def _setup(db_session):
    hall = Hall(name="Зал №1")
    meat = MealType(name="Мясо", sort_order=1)
    fish = MealType(name="Рыба", sort_order=2)
    db_session.add_all([hall, meat, fish])
    await db_session.flush()

    def eater(login, mt_id):
        return User(login=login, password_hash="x", full_name=login,
                    role=UserRole.eater, default_meal_type_id=mt_id)

    e1 = eater("e1", meat.id)
    e2 = eater("e2", fish.id)
    db_session.add_all([e1, e2])
    await db_session.flush()
    db_session.add_all([UserHall(user_id=e1.id, hall_id=hall.id),
                        UserHall(user_id=e2.id, hall_id=hall.id)])
    day = Day(date=dt.date(2026, 6, 10))
    db_session.add(day)
    await db_session.flush()
    for mk in MealKind:
        db_session.add(DayHallMeal(day_id=day.id, hall_id=hall.id, meal_kind=mk,
                                   is_served=(mk != MealKind.snack)))
    await db_session.flush()
    return hall, meat, fish, e1, e2


async def test_daily_report_defaults(db_session):
    hall, meat, fish, e1, e2 = await _setup(db_session)
    rep = await reports.build_daily_report(db_session, on_date=dt.date(2026, 6, 10))
    # по умолчанию никто не ходит -> нули
    assert rep.grand_total == 0
    hall_rep = rep.halls[0]
    assert len(hall_rep.meals) == 4
    assert all(m.total == 0 for m in hall_rep.meals)
    # все активные типы присутствуют
    assert {t.name for t in hall_rep.meals[0].by_type} == {"Мясо", "Рыба"}


async def test_daily_report_counts_going_and_reserve(db_session):
    hall, meat, fish, e1, e2 = await _setup(db_session)
    # заявка e1: идёт на завтрак (Мясо, обычная)
    req = Request(user_id=e1.id, date=dt.date(2026, 6, 10), meal_type_id=meat.id, version=1)
    db_session.add(req)
    await db_session.flush()
    db_session.add_all([
        RequestItem(request_id=req.id, meal_kind=MealKind.breakfast, is_going=True, is_reserve=False),
        RequestItem(request_id=req.id, meal_kind=MealKind.lunch, is_going=True, is_reserve=True),
    ])
    # заявка e2: идёт на завтрак (Рыба, резерв)
    req2 = Request(user_id=e2.id, date=dt.date(2026, 6, 10), meal_type_id=fish.id, version=1)
    db_session.add(req2)
    await db_session.flush()
    db_session.add(RequestItem(request_id=req2.id, meal_kind=MealKind.breakfast,
                               is_going=True, is_reserve=True))
    await db_session.flush()

    rep = await reports.build_daily_report(db_session, on_date=dt.date(2026, 6, 10))
    hall_rep = rep.halls[0]
    breakfast = next(m for m in hall_rep.meals if m.meal_kind == MealKind.breakfast)
    by_name = {t.name: t.count for t in breakfast.by_type}
    assert by_name["Мясо"] == 1 and by_name["Рыба"] == 1
    assert breakfast.total == 2
    reserve_by_name = {t.name: t.count for t in breakfast.reserve_by_type}
    assert reserve_by_name["Рыба"] == 1 and reserve_by_name["Мясо"] == 0
    assert breakfast.reserve_total == 1

    # полдник не подаётся -> не учитывается даже если бы шли
    snack = next(m for m in hall_rep.meals if m.meal_kind == MealKind.snack)
    assert snack.total == 0


async def test_grouped_reports_preserve_hall_and_request_rules(db_session):
    hall, meat, fish, e1, e2 = await _setup(db_session)
    start = dt.date(2026, 6, 10)
    end = start + dt.timedelta(days=1)
    other_hall = Hall(name="Зал №2")
    inactive_type = MealType(name="Архивный тип", is_active=False)
    next_day = Day(date=end)
    db_session.add_all([other_hall, inactive_type, next_day])
    await db_session.flush()
    excluded = User(
        login="excluded", full_name="Питающийся", role=UserRole.eater,
        default_meal_type_id=inactive_type.id,
    )
    request = Request(user_id=e1.id, date=end, meal_type_id=None)
    e1.default_meal_type_id = fish.id
    db_session.add_all([excluded, request, Request(user_id=e2.id, date=start)])
    await db_session.flush()

    day = (await db_session.execute(
        select(Day).where(Day.date == start)
    )).scalar_one()
    db_session.add_all([
        UserHall(user_id=e1.id, hall_id=other_hall.id),
        UserHall(user_id=excluded.id, hall_id=hall.id),
        UserMealDefault(user_id=e1.id, meal_kind=MealKind.breakfast, is_going=True),
        UserMealDefault(user_id=e1.id, meal_kind=MealKind.snack, is_going=True),
        UserMealDefault(user_id=e2.id, meal_kind=MealKind.breakfast, is_going=True),
        UserMealDefault(user_id=excluded.id, meal_kind=MealKind.breakfast, is_going=True),
        DayHallMeal(day_id=day.id, hall_id=other_hall.id, meal_kind=MealKind.breakfast),
        DayHallMeal(day_id=day.id, hall_id=other_hall.id, meal_kind=MealKind.snack),
        DayHallMeal(day_id=next_day.id, hall_id=other_hall.id, meal_kind=MealKind.breakfast),
        RequestItem(
            request_id=request.id, meal_kind=MealKind.breakfast, is_going=True, is_reserve=True,
        ),
    ])

    daily = await reports.build_daily_report(db_session, on_date=start, hall_id=hall.id)
    period = await reports.build_period_report(db_session, start=start, end=end, hall_id=hall.id)
    matrix = await reports.build_period_matrix(db_session, start=start, end=end, hall_id=hall.id)

    assert daily.grand_total == 2
    assert period.grand_total == 3
    assert period.grand_reserve_total == 1
    assert matrix.counts[start][hall.id].by_type[MealKind.breakfast][fish.id] == 1
    assert matrix.counts[start][hall.id].by_type[MealKind.snack][fish.id] == 1
    assert matrix.counts[end][hall.id].reserve[MealKind.breakfast][meat.id] == 1
