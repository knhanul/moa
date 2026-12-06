# Telegram Webhook 보안 설정

## 필수 환경 변수
TELEGRAM_BOT_TOKEN
TELEGRAM_BOT_USERNAME
TELEGRAM_WEBHOOK_SECRET (운영 환경에서 필수)

## Webhook 등록
```bash
curl -X POST "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/setWebhook" \
  -H "Content-Type: application/json" \
  -d '{
    "url": "https://moa.nuni.co.kr/api/telegram/webhook",
    "secret_token": "YOUR_TELEGRAM_WEBHOOK_SECRET",
    "allowed_updates": ["message"]
  }'
```

Telegram은 이후 모든 요청에 X-Telegram-Bot-Api-Secret-Token 헤더를 붙여 보냅니다.
서버는 constant-time 비교로 검증하며, 운영 환경에서 secret 미설정 시 500을 반환합니다.
