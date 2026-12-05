#!/usr/bin/env bash
# Build the call-records Lambda that infra/template.yaml packages from lambda/dist.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${root}/lambda"
npm ci
npm run build
test -f dist/index.js
echo "Built ${root}/lambda/dist/index.js"
