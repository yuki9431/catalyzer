FROM golang:1.27.5-alpine3.24@sha256:b06f2e2c1335c73a9a528db388690cf5190e2d93d1352bfe962ddd2cfc21b968 AS builder

WORKDIR /app

COPY go.mod go.sum ./
RUN go mod download

COPY internal/ internal/
COPY cmd/ cmd/
RUN go build -o server ./cmd/server && go build -o auto-refresh ./cmd/auto-refresh

FROM alpine:3.25.0@sha256:69447917796609cfd4bc55d0e4989e311549510ca3c5ee4eb768e25dce5f78bc

WORKDIR /app

COPY --from=builder /app/server .
COPY --from=builder /app/auto-refresh .

# データファイル
COPY data/ms_list.json data/
COPY data/national_ms_stats.json data/
COPY data/grade_list.json data/
COPY data/jp_ipv4.csv data/
COPY data/jp_ipv6.csv data/
COPY data/jp_apnic_ipv4.csv data/
COPY data/jp_apnic_ipv6.csv data/

# フロントエンド
COPY static/ static/

# Cloud Run はPORT環境変数を設定する
ENV PORT=8080
EXPOSE 8080

CMD ["./server"]
