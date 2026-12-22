FROM node:26-alpine AS web
WORKDIR /build/web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
RUN npm run build

FROM golang:1.27-alpine AS api
WORKDIR /build
COPY go.mod go.sum ./
RUN go mod download
COPY cmd/ ./cmd/
COPY internal/ ./internal/
RUN CGO_ENABLED=0 go build -trimpath -o /out/nox-scribe ./cmd/nox-scribe

FROM python:3.13-slim
RUN groupadd -g 10001 noxsuite && useradd -u 10004 -g 10001 -M -r scribe \
  && mkdir -p /data/files /run/nox-suite /run/nox-auth-admin /srv/nox-scribe/web \
  && chown -R 10004:10001 /data /run/nox-suite /run/nox-auth-admin /srv/nox-scribe
COPY --from=api /out/nox-scribe /usr/local/bin/nox-scribe
COPY --from=web /build/web/dist/ /srv/nox-scribe/web/
COPY internal/app/quality.json worker/scribe_worker.py worker/text_layout.py worker/prompt_context.py worker/review_contract.py worker/pipeline.py worker/omlx.py /srv/nox-scribe/
USER 10004:10001
ENV NOX_SCRIBE_DATA_DIR=/data NOX_SCRIBE_WEB_DIR=/srv/nox-scribe/web PYTHONDONTWRITEBYTECODE=1
EXPOSE 8080
CMD ["nox-scribe"]
