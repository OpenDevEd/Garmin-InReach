#!/usr/bin/env bash
# Run every fixture through inreach.py and through the app's interpret.ts; they must agree.
#   tests/parity.sh            all fixtures
#   tests/parity.sh NAME ...   only these (names without .json)
# Exit 0 if all agree, 1 otherwise (the differences are printed).
set -u
SELF="${BASH_SOURCE[0]}"
SELF="$(readlink -f "$SELF" 2>/dev/null || printf '%s' "$SELF")"
HERE="$(cd "$(dirname "$SELF")" && pwd)"
export TZ=Europe/Berlin
OUT="$(mktemp -d)"
trap 'rm -rf "$OUT"' EXIT

if [ $# -gt 0 ]; then
    files=()
    for n in "$@"; do files+=("$HERE/fixtures/$n.json"); done
else
    files=("$HERE"/fixtures/*.json)
fi

fail=0
for f in "${files[@]}"; do
    name="$(basename "$f" .json)"
    if ! python3 "$HERE/interpret_py.py" "$f" > "$OUT/$name.py.json"; then
        echo "FAIL $name: inreach.py side failed"; fail=1; continue
    fi
    if ! node --experimental-strip-types --no-warnings "$HERE/interpret_ts.mts" "$f" > "$OUT/$name.ts.json"; then
        echo "FAIL $name: app side failed"; fail=1; continue
    fi
    if diff -u --label "inreach.py" --label "app" "$OUT/$name.py.json" "$OUT/$name.ts.json" > "$OUT/$name.diff"; then
        echo "ok   $name"
    else
        echo "FAIL $name"; cat "$OUT/$name.diff"; fail=1
    fi
done
exit $fail
