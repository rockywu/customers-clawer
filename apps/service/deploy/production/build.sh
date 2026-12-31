#!/bin/sh
# Create a Linux release from committed sources only. No developer files or keys.
set -eu
cd "$(git rev-parse --show-toplevel)"
rev=$(git rev-parse --verify HEAD)
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
mkdir -p "$out/src" "$out/release/image"
git archive "$rev:apps/service" go.mod go.sum '*.go' internal cmd deploy scripts/current.json scripts/account-login.json scripts/releases/5 | tar -xf - -C "$out/src"
cd "$out/src"
export CGO_ENABLED=0 GOOS=linux GOARCH=amd64
go build -trimpath -o "$out/release/image/control" ./cmd/control
go build -trimpath -o "$out/release/image/model" ./cmd/server
go build -trimpath -o "$out/release/image/loopback" ./deploy/loopback.go
cp deploy/production/Dockerfile "$out/release/image/"
cp deploy/production/compose.yaml deploy/production/radar.conf deploy/production/control.inc "$out/release/"
cp -R scripts "$out/release/"
echo "$rev" > "$out/release/REVISION"
COPYFILE_DISABLE=1 tar -czf - -C "$out/release" .
