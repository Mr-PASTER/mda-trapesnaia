from __future__ import annotations

import logging
from dataclasses import dataclass

from sqlalchemy.ext.asyncio import AsyncSession

from app.integrations.ldap import LdapUnavailable
from app.repositories import users as users_repo
from app.services import ldap as ldap_service
from app.services import ldap_users

logger = logging.getLogger(__name__)


class SyncFilterMissing(RuntimeError):
    """Не задан фильтр импорта — импортировать весь каталог запрещено."""


class SyncEmptyResult(LdapUnavailable):
    """Фильтр синхронизации не вернул ни одного пользователя."""


@dataclass
class SyncResult:
    created: int = 0
    updated: int = 0
    deactivated: int = 0
    skipped: int = 0

    def summary(self) -> str:
        return (
            f"создано {self.created}, обновлено {self.updated}, "
            f"отключено {self.deactivated}, пропущено {self.skipped}"
        )


async def sync_directory(db: AsyncSession) -> SyncResult:
    """Полная сверка каталога и локальных LDAP-записей.

    :raises SyncFilterMissing: пустой `LDAP_SYNC_FILTER`/`LDAP_USER_FILTER`.
    :raises LdapUnavailable: каталог недоступен; изменений не применяем.
    """
    search_filter = ldap_service.get_ldap_settings().import_filter()
    if not search_filter:
        raise SyncFilterMissing(
            "LDAP_SYNC_FILTER и LDAP_USER_FILTER пусты — импорт всего каталога запрещён"
        )

    try:
        identities = await ldap_service.list_identities(search_filter)
        if not identities:
            raise SyncEmptyResult(
                "фильтр LDAP_SYNC_FILTER / LDAP_USER_FILTER вернул 0 пользователей; "
                "сверка отменена"
            )
        seen: set[str] = set()
        logins: set[str] = set()
        for identity in identities:
            ldap_users.validate_identity(identity)
            login = identity.login.strip().lower()
            if identity.uid in seen or login in logins:
                raise LdapUnavailable("LDAP вернул повторяющийся логин или идентификатор")
            seen.add(identity.uid)
            logins.add(login)
    except LdapUnavailable as exc:
        logger.error("LDAP-синк: ошибка загрузки каталога: %s", exc)
        raise

    stats = SyncResult()

    for user in await users_repo.list_ldap(db):
        if not user.ldap_uid or user.ldap_uid in seen:
            continue
        if user.is_active:
            user.is_active = False
            stats.deactivated += 1
        if user.login in logins:
            # Освобождаем уникальный логин, сохраняя карточку и историю по user.id.
            user.login = f"~ldap-archived-{user.id}"
    await db.flush()

    for identity in identities:
        result = await ldap_users.upsert_ldap_user(db, identity, source="sync")
        if result.user is None:
            if result.skipped == "login_taken":
                stats.skipped += 1
            continue
        if result.created:
            stats.created += 1
        else:
            stats.updated += 1

    logger.info("LDAP-синк: %s", stats.summary())
    return stats
