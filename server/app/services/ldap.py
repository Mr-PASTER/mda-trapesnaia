"""Точка доступа приложения к клиенту каталога.

Настройки и аутентификатор кешируются на процесс; тесты подменяют
``get_ldap_settings`` и ``get_authenticator``.
"""
from __future__ import annotations

from app.integrations.ldap import (
    LdapAuthenticator,
    LdapIdentity,
    LdapSettings,
    LdapUnavailable,
    get_settings,
)

_authenticator: LdapAuthenticator | None = None


def get_ldap_settings() -> LdapSettings:
    return get_settings()


def get_authenticator() -> LdapAuthenticator:
    global _authenticator
    if _authenticator is None:
        _authenticator = LdapAuthenticator(get_ldap_settings())
    return _authenticator


async def authenticate(login: str, password: str) -> LdapIdentity | None:
    return await get_authenticator().authenticate(login, password)


async def login_exists(login: str) -> bool:
    if not get_ldap_settings().enabled:
        return False
    return await get_authenticator().login_exists(login)


async def matches_identity(login: str, uid: str) -> bool:
    if not get_ldap_settings().enabled:
        raise LdapUnavailable("LDAP выключен")
    return await get_authenticator().matches_identity(login, uid)


async def list_identities(search_filter: str) -> list[LdapIdentity]:
    """Все записи каталога, пригодные для импорта."""
    authenticator = get_authenticator()
    entries = await authenticator.list_entries(search_filter)
    return [authenticator.identity_from_entry(entry) for entry in entries]
