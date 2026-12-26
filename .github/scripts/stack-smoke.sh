#!/usr/bin/env sh
# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
#
# Starts the stack of compose.yaml and checks it answers: migrations, worker, API, web, collector.
# Run from the repository root, with the images built (compose.build.yaml) or published
# (UNTRADED_IMAGE_TAG), and the variables compose.yaml requires set. Used by the `images` job of
# ci.yml and by images.yml before a new image becomes `main`.
set -eu

echo "== Migrations applied, worker running"
docker compose up -d worker
timeout 180 sh -c 'until [ "$(docker compose ps -a migrate --format "{{.State}}")" = exited ]; do sleep 2; done'
test "$(docker compose ps -a migrate --format '{{.ExitCode}}')" = 0
docker compose exec -T db psql -U untraded -v ON_ERROR_STOP=1 -c "SELECT count(*) FROM job"
sleep 5
test "$(docker compose ps worker --format '{{.State}}')" = running
# The clips' tools are in the worker's image.
docker compose exec -T worker ffprobe -version >/dev/null
docker compose images

echo "== The worker reads and analyses a match in its child processes"
docker compose exec -T worker mkdir /tmp/smoke
docker compose cp .github/scripts/isolated_smoke.py worker:/tmp/smoke/isolated_smoke.py
docker compose cp packages/untraded-py/tests/fixtures/premier-half worker:/tmp/smoke/fixture
docker compose exec -T worker python /tmp/smoke/isolated_smoke.py

echo "== API and web answer, the web relaying /api"
docker compose up -d web
for _ in $(seq 60); do curl -fsS http://127.0.0.1:3000/api/health && break; sleep 2; done
curl -fsS http://127.0.0.1:3000/api/health | grep '"ok"'
test "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3000/api/me)" = 401
curl -fsS http://127.0.0.1:3000/ | grep -qi 'steam'
test "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3000/api/auth/steam)" = 303

echo "== Collector loads (prints its usage)"
docker compose run --rm --no-deps collector ./node_modules/.bin/tsx src/main.ts help 2>&1 | grep usage
