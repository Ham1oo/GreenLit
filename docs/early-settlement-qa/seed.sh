#!/bin/sh
# Adds demo campaigns to the already running QA chain. Does not bootstrap or reset it.
set -eu
cd "$(dirname "$0")/../.."
docker compose -f docs/early-settlement-qa/compose.yml cp backend/testdata/film.json hardhat:/seed-film.json
docker compose -f docs/early-settlement-qa/compose.yml exec -T hardhat node --input-type=module < docs/early-settlement-qa/seed.mjs
