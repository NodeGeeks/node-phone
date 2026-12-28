#!/usr/bin/env bash
# Build the admin portal Lambda that infra/admin-template.yaml packages from admin/lambda/dist.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${root}"
npm ci
npm run build
test -f lambda/dist/index.js
test -f lambda/dist/web/index.html
echo "Built ${root}/lambda/dist/index.js"
