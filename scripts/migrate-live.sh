#!/bin/bash
# Apply pending database migrations to the LIVE (Neon) database.
# Asks for the connection string so it is never typed into a command,
# saved to a file, or kept in shell history.
cd "$(dirname "$0")/.." || exit 1

echo "Copy the connection string from the Neon console (project prepflow -> Connect)."
printf "Paste it here and press Enter (it will not show on screen): "
IFS= read -rs URL
echo

# Neon sometimes copies it as: psql 'postgresql://...'  -> keep only the address.
URL="${URL#psql }"
URL="$(printf '%s' "$URL" | tr -d "'\"[:space:]")"

case "$URL" in
  postgresql://*|postgres://*) ;;
  *)
    echo "That does not look like a connection string (it should start with postgresql://)."
    echo "Nothing was changed. Run this again and paste the string from Neon."
    exit 1
    ;;
esac

DATABASE_URL="$URL" npx prisma migrate deploy
