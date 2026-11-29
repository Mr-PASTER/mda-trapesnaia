#!/bin/sh
set -eu

cd "$(dirname "$0")/.."

changes=$(git status --porcelain --untracked-files=no)
if [ -n "$changes" ]; then
    echo 'Update stopped: commit or remove local changes to tracked files first.' >&2
    exit 1
fi

git fetch
upstream=$(git rev-parse '@{upstream}')
git merge --ff-only --no-overwrite-ignore "$upstream"
revision=$(git rev-parse HEAD)
if [ "$revision" != "$upstream" ]; then
    echo 'Update stopped: the current branch has local commits ahead of its upstream.' >&2
    exit 1
fi

echo "Deploying $revision"
docker compose up -d --build --wait
