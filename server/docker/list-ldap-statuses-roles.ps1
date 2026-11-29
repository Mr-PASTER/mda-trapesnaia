param(
    [string]$Container = 'mda_api',
    [ValidateRange(1, 120)]
    [int]$TimeoutSeconds = 20
)

$ErrorActionPreference = 'Stop'
$docker = Get-Command docker.exe -CommandType Application -ErrorAction SilentlyContinue |
    Select-Object -First 1 -ExpandProperty Path
if (-not $docker) {
    $docker = Join-Path $env:ProgramFiles 'Docker/Docker/resources/bin/docker.exe'
    if (-not (Test-Path -LiteralPath $docker -PathType Leaf)) {
        throw 'docker.exe was not found. Open a new PowerShell window after installing Docker Desktop.'
    }
}

$probe = @'
import json
import logging
import re
import sys
from collections import defaultdict

from ldap3 import BASE, SUBTREE
from ldap3.utils.dn import parse_dn
from app.integrations.ldap import Ldap3Connector, LdapSettings

logging.disable(logging.CRITICAL)

status_names = {
    "accountStatus", "employeeStatus", "userStatus", "status", "studentStatus",
    "eduPersonAffiliation", "eduPersonPrimaryAffiliation", "nsAccountLock",
    "userAccountControl",
}
role_names = {"role", "roles", "userRole", "nsRole", "nsRoleDN", "memberOf"}
deny = ("password", "credential", "login", "secret", "mail", "device", "token", "cert")
role_containers = {"roles", "role", "applicationroles", "application roles"}
safe_category = re.compile(r"^[\w][\w .:/()-]{0,95}$", re.UNICODE)
cookie_oid = "1.2.840.113556.1.4.319"
statuses = defaultdict(set)
roles = defaultdict(set)
stage = "configuration"
connection = None


def attrs(entry):
    return {key.lower(): value for key, value in entry.get("attributes", {}).items()}


def values(items):
    if isinstance(items, (list, tuple, set)):
        return items
    return () if items is None else (items,)


def role_label(value, membership=False):
    if not isinstance(value, str):
        return None
    if "=" in value:
        try:
            dn = parse_dn(value)
        except Exception:
            return None
        if not dn or dn[0][0].lower() != "cn":
            return None
        if membership and not any(
            key.lower() in {"cn", "ou"} and label.casefold() in role_containers
            for key, label, _ in dn[1:]
        ):
            return None
        value = dn[0][1]
    elif membership:
        return None
    return value if safe_category.fullmatch(value) else None


def add_values(entry, status_lookup, role_lookup):
    for key, items in attrs(entry).items():
        if key in status_lookup:
            for value in values(items):
                if key == "useraccountcontrol":
                    try:
                        statuses[status_lookup[key]].add(
                            "disabled" if int(value) & 2 else "enabled"
                        )
                    except (TypeError, ValueError):
                        pass
                elif isinstance(value, (str, int, bool)) and safe_category.fullmatch(str(value)):
                    statuses[status_lookup[key]].add(str(value))
        if key in role_lookup:
            for value in values(items):
                label = role_label(value, membership=key == "memberof")
                if label:
                    roles[role_lookup[key]].add(label)


try:
    cfg = LdapSettings(_env_file=None, timeout=int(sys.argv[1]))
    search_filter = cfg.import_filter()
    if not (cfg.enabled and search_filter and cfg.base_dn and cfg.bind_dn and cfg.bind_password):
        print(json.dumps({"error": "LDAP disabled or configuration incomplete"}))
        sys.exit(1)
    stage = "connect"
    connection = Ldap3Connector(cfg).connect()
    stage = "service_bind"
    if not connection.bind(cfg.bind_dn, cfg.bind_password):
        print(json.dumps({"error": stage}))
        sys.exit(2)
    raw = connection._connection

    # Some servers restrict reads of the schema. Keep the known attributes in that case.
    try:
        raw.search("", "(objectClass=*)", search_scope=BASE, attributes=["subschemaSubentry"])
        roots = [e for e in raw.response or [] if e.get("type") == "searchResEntry"]
        schema = next(iter(values(attrs(roots[0]).get("subschemasubentry"))), None) if roots else None
        if schema and isinstance(schema, str):
            raw.search(schema, "(objectClass=subschema)", search_scope=BASE, attributes=["attributeTypes"])
            for entry in raw.response or []:
                for definition in values(attrs(entry).get("attributetypes")):
                    if not isinstance(definition, str):
                        continue
                    names = re.search(r"\bNAME\s+('[-\w]+'|\(\s*(?:'[-\w]+'\s*)+\))", definition)
                    if not names:
                        continue
                    for name in re.findall(r"'([-\w]+)'", names[1]):
                        key = name.casefold()
                        if any(part in key for part in deny):
                            continue
                        if key.endswith(("status", "accountlock")):
                            status_names.add(name)
                        if key.endswith(("role", "roles", "roledn")):
                            role_names.add(name)
    except Exception:
        pass

    stage = "search"
    status_lookup = {name.lower(): name for name in sorted(status_names)}
    role_lookup = {name.lower(): name for name in sorted(role_names)}
    requested = sorted(set(status_lookup.values()) | set(role_lookup.values()))
    cookie = None
    for _ in range(1000):
        raw.search(
            search_base=cfg.base_dn, search_filter=search_filter, search_scope=SUBTREE,
            attributes=requested, paged_size=250, paged_cookie=cookie, paged_criticality=True,
        )
        result = raw.result or {}
        reply = raw.response or []
        if result.get("result") != 0 or any(
            entry.get("type") == "searchResRef" for entry in reply
        ):
            details = {"error": stage}
            if isinstance(result.get("result"), int):
                details["ldap_code"] = result["result"]
            print(json.dumps(details))
            sys.exit(3)
        for entry in reply:
            if entry.get("type") == "searchResEntry":
                add_values(entry, status_lookup, role_lookup)
        cookie = result.get("controls", {}).get(cookie_oid, {}).get("value", {}).get("cookie")
        if not cookie:
            print(json.dumps({
                "statuses": {key: sorted(items) for key, items in sorted(statuses.items())},
                "roles": {key: sorted(items) for key, items in sorted(roles.items())},
            }, indent=2))
            break
    else:
        print(json.dumps({"error": "LDAP page limit reached"}))
        sys.exit(4)
except Exception as exc:
    cause = exc.__cause__ or exc
    details = {"error": stage, "type": type(cause).__name__}
    if isinstance(cause, TimeoutError) or re.search(r"timed out|timeout", str(cause), re.I):
        details["reason"] = "timeout"
    print(json.dumps(details))
    sys.exit(5)
finally:
    if connection is not None:
        try:
            connection.unbind()
        except Exception:
            pass
'@

$result = $probe | & $docker exec -i $Container python - $TimeoutSeconds
$exitCode = $LASTEXITCODE
if ($result) {
    $result -join [Environment]::NewLine | ConvertFrom-Json | ConvertTo-Json -Depth 5
}
exit $exitCode
