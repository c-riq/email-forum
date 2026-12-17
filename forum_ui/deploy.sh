#!/bin/bash

# Build the UI once and upload it to each instance's public bucket, with that
# instance's data next to it under forum/. Every forum runs the same software.
# No --delete here: the buckets also hold the published emails and PDFs.
# Usage: forum_ui/deploy.sh [instance ...]   (default: every instance)

set -euo pipefail
cd "$(dirname "$0")"

INSTANCES=../config/instances
ids=("$@")
if [ ${#ids[@]} -eq 0 ]; then
  shopt -s nullglob
  for config in "$INSTANCES"/*/forum.json; do ids+=("$(basename "$(dirname "$config")")"); done
  [ ${#ids[@]} -gt 0 ] || { echo "No instances in $INSTANCES"; exit 1; }
fi

field() { node -p "require('$INSTANCES/$1/forum.json').$2"; }

npm run build

for id in "${ids[@]}"; do
  bucket=$(field "$id" aws.publicBucket)
  profile=$(field "$id" aws.profile)

  aws s3 sync dist/ "s3://${bucket}/" \
      --profile "${profile}" \
      --exclude "index.html" \
      --exclude "emails/*" \
      --exclude "attachments/*" \
      --exclude "forum/*"

  # Instance data first, so the new index.html never loads without it.
  for name in forum.json registry.json logo.png; do
    aws s3 cp "$INSTANCES/$id/$name" "s3://${bucket}/forum/$name" \
        --profile "${profile}" \
        --cache-control "no-cache"
  done

  aws s3 cp dist/index.html "s3://${bucket}/index.html" \
      --profile "${profile}" \
      --cache-control "no-cache"

  echo "Deployed ${id}: https://$(field "$id" domain)"
done
