#!/bin/bash

# Sync an instance's received emails to a local directory
# Uses AWS CLI sync for efficient incremental downloads
# Usage: ./sync_emails.sh <instance>

cd "$(dirname "$0")"
INSTANCE="${1:?Usage: ./sync_emails.sh <instance>}"
field() { node -p "require('../config/instances/${INSTANCE}/forum.json').$1"; }

BUCKET_NAME="$(field aws.privateBucket)"
LOCAL_DIR="./s3_emails/${INSTANCE}"
AWS_PROFILE="$(field aws.profile)"

echo "Syncing emails from S3 bucket: $BUCKET_NAME"
echo "Local directory: $LOCAL_DIR"
echo ""

aws s3 sync "s3://${BUCKET_NAME}/emails/" "${LOCAL_DIR}/" \
    --profile "${AWS_PROFILE}" \
    --delete \
    --exact-timestamps

echo ""
echo "Sync complete!"
echo "Files stored in: $LOCAL_DIR"
