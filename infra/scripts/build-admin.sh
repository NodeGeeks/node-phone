#!/usr/bin/env bash
# Build the admin portal Lambda that infra/admin-template.yaml packages.
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
exec "${root}/admin/scripts/build.sh"
