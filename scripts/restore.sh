#!/bin/sh
cd "$(dirname "$0")/.." || exit 1
exec npm run --silent restore -- "$@"
