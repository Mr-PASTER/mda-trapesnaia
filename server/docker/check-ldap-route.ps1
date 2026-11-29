param(
    [string]$Container = 'mda_api',
    [ValidateRange(1, 120)]
    [int]$TimeoutSeconds = 20,
    [switch]$Search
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
import socket
import sys
from time import monotonic
from uuid import uuid4

from app.integrations.ldap import Ldap3Connector, LdapAuthenticator, LdapSettings

logging.disable(logging.CRITICAL)
mode, timeout = sys.argv[1], float(sys.argv[2])


def check(label, operation):
    start = monotonic()
    try:
        result = operation()
    except Exception as exc:
        cause = exc.__cause__ or exc
        message = str(cause).lower()
        if isinstance(cause, TimeoutError) or "timed out" in message or "timeout" in message:
            reason = "timeout"
        elif isinstance(cause, socket.gaierror):
            reason = "DNS failure"
        elif isinstance(cause, ConnectionRefusedError) or "connection refused" in message:
            reason = "connection refused"
        else:
            reason = type(cause).__name__
        print(f"{label} FAIL ({reason}, {monotonic() - start:.2f} s)")
        sys.exit(1)
    if result is False:
        print(f"{label} FAIL (rejected, {monotonic() - start:.2f} s)")
        sys.exit(1)
    print(f"{label} OK ({monotonic() - start:.2f} s)", flush=True)
    return result


try:
    settings = LdapSettings(_env_file=None, timeout=timeout)
    endpoint = settings.endpoint() if settings.enabled else None
except Exception:
    endpoint = None
if endpoint is None:
    sys.exit("FAIL LDAP configuration in container")

if mode == "target":
    print(json.dumps({"host": endpoint.host, "port": endpoint.port}))
    sys.exit()

check("Docker DNS", lambda: socket.getaddrinfo(endpoint.host, endpoint.port))


def check_tcp():
    with socket.create_connection((endpoint.host, endpoint.port), timeout=timeout):
        pass


def check_search(connection, label, search_filter, attributes):
    raw = connection._connection
    start = monotonic()
    try:
        connection.search(settings.base_dn, search_filter, attributes, size_limit=2)
    except Exception as exc:
        result = raw.result or {}
        referrals = sum(item.get("type") == "searchResRef" for item in (raw.response or []))
        code = result.get("result") if result.get("type") == "searchResDone" else None
        code = code if isinstance(code, int) else "-"
        cause = exc.__cause__ or exc
        print(
            f"{label} FAIL ({type(cause).__name__}, LDAP result={code}, "
            f"referrals={referrals}, {monotonic() - start:.2f} s)"
        )
        return False
    print(f"{label} OK ({monotonic() - start:.2f} s)")
    return True


check("Docker TCP", check_tcp)
connection = check("Docker LDAP connect", Ldap3Connector(settings).connect)
try:
    check("Docker LDAP service bind", lambda: connection.bind(
        settings.bind_dn, settings.bind_password
    ))
    if mode == "search":
        probe_login = "mda-probe-" + uuid4().hex
        authenticator = LdapAuthenticator(settings)
        login_ok = check_search(
            connection,
            "Docker LDAP login search",
            authenticator.build_search_filter(probe_login),
            [settings.name_attr, settings.id_attr],
        )
        base_filter = authenticator.build_search_filter(probe_login, apply_user_filter=False)
        create_ok = check_search(
            connection,
            "Docker LDAP local-user check",
            f"(|({settings.login_attr}={probe_login}){base_filter})",
            [],
        )
        if not (login_ok and create_ok):
            sys.exit(1)
finally:
    try:
        connection.unbind()
    except Exception:
        pass
'@

$targetJson = $probe | & $docker exec -i $Container python - target $TimeoutSeconds
if ($LASTEXITCODE -ne 0) {
    exit $LASTEXITCODE
}
$target = $targetJson | ConvertFrom-Json

$stopwatch = [System.Diagnostics.Stopwatch]::StartNew()
$addresses = $null
try {
    $lookup = [System.Net.Dns]::GetHostAddressesAsync([string]$target.host)
    if (-not $lookup.Wait([TimeSpan]::FromSeconds($TimeoutSeconds))) {
        throw [TimeoutException]::new()
    }
    $addresses = $lookup.GetAwaiter().GetResult()
    if ($addresses.Count -eq 0) { throw [InvalidOperationException]::new() }
    'Windows DNS OK ({0:F2} s)' -f $stopwatch.Elapsed.TotalSeconds
} catch {
    'Windows DNS FAIL ({0}, {1:F2} s)' -f $_.Exception.GetBaseException().GetType().Name, $stopwatch.Elapsed.TotalSeconds
}

if ($addresses) {
    $stopwatch.Restart()
    $client = [System.Net.Sockets.TcpClient]::new()
    try {
        $connect = $client.ConnectAsync([System.Net.IPAddress[]]$addresses, [int]$target.port)
        if (-not $connect.Wait([TimeSpan]::FromSeconds($TimeoutSeconds))) {
            throw [TimeoutException]::new()
        }
        'Windows TCP OK ({0:F2} s)' -f $stopwatch.Elapsed.TotalSeconds
    } catch {
        $reason = $_.Exception.GetBaseException()
        if ($reason -is [System.Net.Sockets.SocketException]) {
            $reason = $reason.SocketErrorCode
        } else {
            $reason = $reason.GetType().Name
        }
        'Windows TCP FAIL ({0}, {1:F2} s)' -f $reason, $stopwatch.Elapsed.TotalSeconds
    } finally {
        $client.Dispose()
    }
}

$mode = if ($Search) { 'search' } else { 'probe' }
$probe | & $docker exec -i $Container python - $mode $TimeoutSeconds
exit $LASTEXITCODE
