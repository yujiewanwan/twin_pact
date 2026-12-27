#!/bin/sh
# Run from any directory with existing offline dependencies.
set -eu
unset OPENAI_API_KEY
export PYTHONDONTWRITEBYTECODE=1
cd "$(dirname "$0")"
node --check src/main/resources/static/app.js
node --test tests/js/insights.test.js
"${MVN:-mvn}" -o package
python3 tests/python/check_jar.py
for suite in weekday_e2e edit_e2e native_e2e voice_e2e openai_ui_check insights_e2e java_verify migration_check; do
    echo "$suite"
    python3 -u "tests/python/$suite.py"
done
