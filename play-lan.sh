#!/usr/bin/env sh
# Turbo Poyga в локальной сети: запустите на компьютере, друзья откроют адрес на телефонах.
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo "Нужен Node.js 20 или новее: https://nodejs.org"
  exit 1
fi
npm install --include=dev && npm run lan
