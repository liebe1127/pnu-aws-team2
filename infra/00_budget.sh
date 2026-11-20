#!/usr/bin/env bash
# 비용 알림: 실제 사용액이 50 / 100 / 150달러를 넘으면 메일
# 사용법: ./00_budget.sh you@example.com
source "$(dirname "$0")/config.sh"
EMAIL="${1:?사용법: ./00_budget.sh 이메일주소}"

# IncludeCredit=false: 크레딧으로 상쇄돼도 실제 사용액 기준으로 알림이 오게 함
BUDGET=$(cat <<EOF
{"BudgetName":"${PREFIX}-hackathon","BudgetLimit":{"Amount":"200","Unit":"USD"},
 "TimeUnit":"MONTHLY","BudgetType":"COST",
 "CostTypes":{"IncludeCredit":false,"IncludeRefund":false}}
EOF
)

NOTI="["
for T in 50 100 150; do
  NOTI+="{\"Notification\":{\"NotificationType\":\"ACTUAL\",\"ComparisonOperator\":\"GREATER_THAN\",\"Threshold\":${T},\"ThresholdType\":\"ABSOLUTE_VALUE\"},\"Subscribers\":[{\"SubscriptionType\":\"EMAIL\",\"Address\":\"${EMAIL}\"}]},"
done
NOTI="${NOTI%,}]"

aws budgets create-budget --account-id "$ACCOUNT_ID" \
  --budget "$BUDGET" --notifications-with-subscribers "$NOTI"
echo "OK: 예산 알림 생성 (50/100/150 USD → $EMAIL)"
