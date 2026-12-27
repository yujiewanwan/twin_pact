#!/bin/sh
# Run from the repository root with existing offline dependencies.
set -eu
unset OPENAI_API_KEY
node --check app.js
node --test insights.test.js
"${MVN:-mvn}" -o package
for suite in edit_e2e native_e2e voice_e2e java_verify migration_check; do
    echo "$suite"
    python3 -u "$suite.py"
done
