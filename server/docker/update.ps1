$ErrorActionPreference = 'Stop'

Push-Location -LiteralPath (Join-Path $PSScriptRoot '..')
try {
    $changes = git status --porcelain --untracked-files=no
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    if ($changes) {
        throw 'Update stopped: commit or remove local changes to tracked files first.'
    }

    git fetch
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    $upstream = git rev-parse '@{upstream}'
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    git merge --ff-only --no-overwrite-ignore $upstream
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    $revision = git rev-parse HEAD
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    if ($revision -ne $upstream) {
        throw 'Update stopped: the current branch has local commits ahead of its upstream.'
    }

    Write-Output "Deploying $revision"
    docker compose up -d --build --wait
    exit $LASTEXITCODE
} finally {
    Pop-Location
}
