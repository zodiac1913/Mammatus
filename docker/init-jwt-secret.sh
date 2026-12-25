#!/bin/bash

initialize_jwt_secret() {
  if [ -n "${JWT_SECRET:-}" ]; then
    export JWT_SECRET
    return
  fi

  local secret_file="$1/.mammatus-jwt-secret"
  local temporary_file

  if [ ! -e "$secret_file" ]; then
    temporary_file=$(umask 077; mktemp "$1/.mammatus-jwt-secret.XXXXXXXX") || {
      echo "Failed to create a temporary JWT secret file." >&2
      return 1
    }
    if ! openssl rand -hex 32 > "$temporary_file"; then
      rm -f "$temporary_file"
      echo "Failed to generate a JWT secret." >&2
      return 1
    fi
    if ! ln "$temporary_file" "$secret_file" 2>/dev/null && [ ! -f "$secret_file" ]; then
      rm -f "$temporary_file"
      echo "Failed to save the JWT secret." >&2
      return 1
    fi
    rm "$temporary_file" || return 1
  fi

  if ! JWT_SECRET=$(cat "$secret_file") || [ -z "$JWT_SECRET" ]; then
    echo "The JWT secret file is missing, unreadable, or empty." >&2
    return 1
  fi
  chmod 600 "$secret_file" || return 1
  export JWT_SECRET
}
