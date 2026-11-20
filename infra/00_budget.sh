#!/usr/bin/env bash
# 비용 알림 (월 예산 200달러, 이메일)
#   실제 사용액(ACTUAL): 10 / 25 / 50 / 100 / 150달러를 넘으면
#   예측 사용액(FORECASTED): 이번 달 예상이 25 / 100달러를 넘으면 (사용 이력이 짧으면 AWS가 예측을 만들지 않아 늦게 올 수 있음)
# Budgets는 사용액 반영이 몇 시간 늦다. 즉시 막는 장치는 Lambda 동시 실행 상한(04)과 Athena 스캔 상한(02)이다.
# 사용법: ./00_budget.sh you@example.com   (예산이 이미 있으면 빠진 알림만 추가. 여러 번 실행해도 안전)
source "$(dirname "$0")/config.sh"
EMAIL="${1:?사용법: ./00_budget.sh 이메일주소}"

# IncludeCredit=false: 크레딧으로 상쇄돼도 실제 사용액 기준으로 알림이 오게 함
BUDGET=$(cat <<EOF
{"BudgetName":"${PREFIX}-hackathon","BudgetLimit":{"Amount":"200","Unit":"USD"},
 "TimeUnit":"MONTHLY","BudgetType":"COST",
 "CostTypes":{"IncludeCredit":false,"IncludeRefund":false}}
EOF
)

# "종류:금액" 목록. 한 예산의 알림은 최대 10개(AWS 한도, 미확인 시 콘솔에서 확인)
ALERTS="ACTUAL:10 ACTUAL:25 ACTUAL:50 ACTUAL:100 ACTUAL:150 FORECASTED:25 FORECASTED:100"
noti() { # type threshold
  printf '{"NotificationType":"%s","ComparisonOperator":"GREATER_THAN","Threshold":%s,"ThresholdType":"ABSOLUTE_VALUE"}' "$1" "$2"
}
SUB=$(printf '[{"SubscriptionType":"EMAIL","Address":"%s"}]' "$EMAIL")

if aws budgets describe-budget --account-id "$ACCOUNT_ID" --budget-name "${PREFIX}-hackathon" >/dev/null 2>&1; then
  echo "있음: Budget ${PREFIX}-hackathon → 빠진 알림만 추가"
  for A in $ALERTS; do
    if aws budgets create-notification --account-id "$ACCOUNT_ID" --budget-name "${PREFIX}-hackathon" \
        --notification "$(noti "${A%%:*}" "${A##*:}")" --subscribers "$SUB" >/dev/null 2>&1; then
      echo "  추가: ${A%%:*} ${A##*:} USD"
    else
      echo "  있음(또는 실패): ${A%%:*} ${A##*:} USD"
    fi
  done
else
  NOTI="["
  for A in $ALERTS; do
    NOTI+="{\"Notification\":$(noti "${A%%:*}" "${A##*:}"),\"Subscribers\":${SUB}},"
  done
  NOTI="${NOTI%,}]"
  aws budgets create-budget --account-id "$ACCOUNT_ID" \
    --budget "$BUDGET" --notifications-with-subscribers "$NOTI"
  echo "생성: Budget ${PREFIX}-hackathon"
fi
echo "OK: 예산 알림 (실제 10/25/50/100/150, 예측 25/100 USD → $EMAIL)"
echo "확인: aws budgets describe-notifications-for-budget --account-id $ACCOUNT_ID --budget-name ${PREFIX}-hackathon"
