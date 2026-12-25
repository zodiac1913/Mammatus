#!/bin/sh
set -eu

root=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
cd "$root"

if [ ! -t 0 ]; then
  printf 'This script requires an interactive terminal for deletion confirmations.\n' >&2
  exit 1
fi

printf '%s\n' \
  'WARNING: Resetting a volume permanently deletes its contents.' \
  'Deleting only the database leaves uploaded files orphaned.' \
  'Deleting only files leaves database records pointing to missing files.' \
  'Back up anything you need before continuing.'

ask() {
  while :; do
    printf '%s [y/n]: ' "$1"
    IFS= read -r answer || exit 1
    case "$answer" in
      y|Y) return 0 ;;
      n|N) return 1 ;;
      *) printf 'Enter y or n.\n' ;;
    esac
  done
}

reset_db=false
reset_files=false
if ask 'Delete the database and all accounts and metadata?'; then reset_db=true; fi
if ask 'Delete all uploaded files?'; then reset_files=true; fi

if [ "$reset_db" = false ] && [ "$reset_files" = false ]; then
  printf 'No data selected for deletion. Starting the existing installation.\n'
  exec "$root/spin_up-mammatus.sh"
fi

config=$(docker compose --project-directory "$root" -f "$root/docker-compose.yml" config)
project=$(printf '%s\n' "$config" | sed -n 's/^name: //p')
if [ -z "$project" ]; then
  printf 'Could not determine the Compose project name; nothing was deleted.\n' >&2
  exit 1
fi

volume_name() {
  printf '%s\n' "$config" | awk -v target="$1" '
    /^volumes:$/ { in_volumes = 1; next }
    in_volumes && /^[^ ]/ { exit }
    in_volumes && /^  [^ ]/ { selected = ($1 == target ":"); next }
    in_volumes && selected && /^    name: / { print $2; exit }
  '
}

db_volume=
files_volume=
if [ "$reset_db" = true ]; then
  db_volume=$(volume_name mammatus_db)
  if [ -z "$db_volume" ]; then
    printf 'Could not resolve the database volume; nothing was deleted.\n' >&2
    exit 1
  fi
fi
if [ "$reset_files" = true ]; then
  files_volume=$(volume_name mammatus_data)
  if [ -z "$files_volume" ]; then
    printf 'Could not resolve the file volume; nothing was deleted.\n' >&2
    exit 1
  fi
fi

printf '\nCompose project: %s\n' "$project"
if [ "$reset_db" = true ]; then printf 'Database volume: %s\n' "$db_volume"; fi
if [ "$reset_files" = true ]; then printf 'File volume: %s\n' "$files_volume"; fi
printf 'Type DELETE to permanently delete the selected volumes, or anything else to cancel: '
IFS= read -r confirmation || exit 1
if [ "$confirmation" != DELETE ]; then
  printf 'Cancelled; nothing was deleted.\n'
  exit 1
fi

docker compose --project-directory "$root" -f "$root/docker-compose.yml" stop mammatus
docker compose --project-directory "$root" -f "$root/docker-compose.yml" rm -f mammatus
existing_volumes=$(docker volume ls -q)
if [ -n "$db_volume" ] && printf '%s\n' "$existing_volumes" | grep -Fxq -- "$db_volume"; then docker volume rm "$db_volume"; fi
if [ -n "$files_volume" ] && printf '%s\n' "$existing_volumes" | grep -Fxq -- "$files_volume"; then docker volume rm "$files_volume"; fi

exec "$root/spin_up-mammatus.sh"
