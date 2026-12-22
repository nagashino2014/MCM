FROM node:22-alpine AS deps
WORKDIR /app/frontend
COPY frontend/package*.json ./
RUN npm config set strict-ssl false && npm ci --no-audit --no-fund --foreground-scripts

FROM node:22-alpine AS builder
WORKDIR /app/frontend
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/frontend/node_modules ./node_modules
COPY frontend ./
COPY scraper ../scraper
RUN npm run build && node scripts/build-batch.mjs

FROM node:22-alpine AS runner
WORKDIR /app/frontend
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=builder /app/frontend/.next ./.next
COPY --from=builder /app/frontend/public ./public
COPY --from=builder /app/frontend/package*.json ./
# next start 는 실행 시 next.config.mjs 를 다시 읽는다 — 빌드에 박히지 않는 실행 설정(미들웨어 본문 한도
# middlewareClientMaxBodySize 등)은 이 파일이 없으면 기본값으로 돈다(2026-09-22: 10MB 초과 업로드 실패 실측).
COPY --from=builder /app/frontend/next.config.mjs ./
COPY --from=builder /app/frontend/node_modules ./node_modules
# RDS 서버 인증서 검증(PGSSL_REJECT_UNAUTHORIZED=true, R0B 09-23 전환) — Aurora 는 AWS RDS 리전 CA 로 서명하므로
# 공개 번들을 Node 신뢰 저장소에 추가한다. 없으면 instrumentation 훅의 첫 DB 접속에서
# "unable to get local issuer certificate" 로 서버가 못 뜬다(2026-09-30 next:628 실측). 번들 = truststore.pki.rds.amazonaws.com
COPY infra/aws/rds-ca/ap-northeast-2-bundle.pem /opt/mcm/rds-ca/ap-northeast-2-bundle.pem
ENV NODE_EXTRA_CA_CERTS=/opt/mcm/rds-ca/ap-northeast-2-bundle.pem
# start 스크립트의 --keepAliveTimeout(310초)은 ALB idle_timeout(infra/aws/main.tf, 300초)보다 길어야 한다. 짧으면(Node 기본 5초)
# 서버가 막 닫는 유휴 연결로 ALB 가 요청을 보내 간헐적 502 가 난다(2026-12-22 실측). ALB 값을 올리면 함께 올린다.
EXPOSE 3000
CMD ["npm", "run", "start"]
