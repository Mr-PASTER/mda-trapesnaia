from types import SimpleNamespace

from app.core.config import settings
from app.integrations.ldap.config import LdapSettings
from app.jobs.ldap_sync import run_ldap_sync
from app.jobs.scheduler import create_scheduler
from app.services import ldap as ldap_service


def test_scheduler_has_daily_maintenance_job():
    scheduler = create_scheduler()
    jobs = scheduler.get_jobs()
    assert any(j.id == "daily_maintenance" for j in jobs)


def test_scheduler_adds_ldap_sync_when_enabled(monkeypatch):
    monkeypatch.setattr(
        ldap_service,
        "get_ldap_settings",
        lambda: SimpleNamespace(
            enabled=True, sync_enabled=True, sync_hour=4,
            import_filter=lambda: "(uid=*)",
        ),
    )

    scheduler = create_scheduler()

    job = scheduler.get_job("ldap_sync")
    assert job is not None
    assert job.func is run_ldap_sync
    assert str(job.trigger) == "cron[hour='4', minute='59']"
    assert str(job.trigger.timezone) == settings.timezone


def test_scheduler_skips_ldap_sync_if_ldap_is_disabled(monkeypatch):
    monkeypatch.setattr(
        ldap_service, "get_ldap_settings", lambda: LdapSettings(sync_enabled=True)
    )

    scheduler = create_scheduler()

    assert scheduler.get_job("ldap_sync") is None


def test_scheduler_skips_ldap_sync_without_an_import_filter(monkeypatch):
    monkeypatch.setattr(
        ldap_service,
        "get_ldap_settings",
        lambda: SimpleNamespace(enabled=True, sync_enabled=True, import_filter=lambda: ""),
    )

    assert create_scheduler().get_job("ldap_sync") is None
