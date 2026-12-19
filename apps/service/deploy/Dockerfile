# syntax=docker/dockerfile:1
FROM golang:1.26-alpine AS build
WORKDIR /src
COPY . .
ENV CGO_ENABLED=0
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    go build -trimpath -o /out/control ./cmd/control && \
    go build -trimpath -o /out/model ./cmd/server && \
    go build -trimpath -o /out/loopback ./deploy/loopback.go

FROM scratch
COPY --from=build /out/ /clawer/
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
ENV HOME=/home/clawer
