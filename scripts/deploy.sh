#!/usr/bin/env bash
# デプロイ手順スクリプト（実行は本人が行う。事前に AWS CLI / SAM CLI の認証が必要）
set -euo pipefail

STACK_NAME="${1:-aws-9toa-plusjoker-serverless}"
REGION="${AWS_REGION:-ap-northeast-1}"
ALERT_EMAIL="${ALERT_EMAIL:-}"
MONTHLY_BUDGET_USD="${MONTHLY_BUDGET_USD:-3}"
TTL_DAYS="${TTL_DAYS:-365}"
LOG_RETENTION_DAYS="${LOG_RETENTION_DAYS:-14}"

echo "==> [1/4] Building SAM application..."
sam build

echo "==> [2/4] Deploying CloudFormation stack: ${STACK_NAME} (${REGION})..."
PARAM_OVERRIDES="TtlDays=${TTL_DAYS} LogRetentionDays=${LOG_RETENTION_DAYS} MonthlyBudgetUsd=${MONTHLY_BUDGET_USD}"
if [[ -n "${ALERT_EMAIL}" ]]; then
  PARAM_OVERRIDES="${PARAM_OVERRIDES} AlertEmail=${ALERT_EMAIL}"
fi

sam deploy \
  --stack-name "${STACK_NAME}" \
  --region "${REGION}" \
  --capabilities CAPABILITY_IAM \
  --resolve-s3 \
  --no-fail-on-empty-changeset \
  --parameter-overrides ${PARAM_OVERRIDES}

echo "==> [3/4] Fetching stack outputs & generating frontend/config.js..."
get_output() {
  aws cloudformation describe-stacks \
    --stack-name "${STACK_NAME}" \
    --region "${REGION}" \
    --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue" \
    --output text
}

API_ENDPOINT="$(get_output ApiEndpoint)"
BUCKET_NAME="$(get_output FrontendBucketName)"
DIST_ID="$(get_output CloudFrontDistributionId)"
CLOUDFRONT_URL="$(get_output CloudFrontUrl)"

cat > frontend/config.js <<EOF
window.POKER_CONFIG = {
  apiEndpoint: "${API_ENDPOINT}"
};
EOF

echo "==> [4/4] Uploading frontend to s3://${BUCKET_NAME} & invalidating CloudFront..."
aws s3 cp frontend/index.html "s3://${BUCKET_NAME}/index.html" \
  --cache-control "no-cache, no-store, must-revalidate" \
  --content-type "text/html; charset=utf-8"

aws s3 cp frontend/config.js "s3://${BUCKET_NAME}/config.js" \
  --cache-control "no-cache, no-store, must-revalidate" \
  --content-type "application/javascript; charset=utf-8"

# PWA用静的アセット（manifest / Service Worker / アイコン）
aws s3 cp frontend/manifest.json "s3://${BUCKET_NAME}/manifest.json" \
  --cache-control "no-cache, no-store, must-revalidate" \
  --content-type "application/manifest+json; charset=utf-8"
aws s3 cp frontend/sw.js "s3://${BUCKET_NAME}/sw.js" \
  --cache-control "no-cache, no-store, must-revalidate" \
  --content-type "application/javascript; charset=utf-8"
aws s3 cp frontend/icon.svg "s3://${BUCKET_NAME}/icon.svg" \
  --cache-control "public, max-age=86400" \
  --content-type "image/svg+xml"

aws cloudfront create-invalidation \
  --distribution-id "${DIST_ID}" \
  --paths "/index.html" "/config.js" "/manifest.json" "/sw.js" "/icon.svg" > /dev/null

echo ""
echo "============================================================"
echo " Deploy completed!"
echo " Frontend URL : ${CLOUDFRONT_URL}"
echo " API Endpoint : ${API_ENDPOINT}"
echo " S3 Bucket    : ${BUCKET_NAME}"
echo "============================================================"
