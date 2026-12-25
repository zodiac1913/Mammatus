#!/bin/sh
set -eu

root=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
cd "$root"

docker compose --project-directory "$root" -f "$root/docker-compose.yml" up -d --build

printf '\nMammatus is starting. Open http://localhost:9930 when it is ready.\n'
printf 'For a new database, use Create an account to register the first administrator.\n'
printf 'Check startup with: docker compose logs -f mammatus\n'
