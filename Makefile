REGISTRY ?= quay.io/crc-org
IMAGE ?= concurrency
VERSION ?= v0.1

IMG = $(REGISTRY)/$(IMAGE):$(VERSION)

build:
	podman build -t $(IMG) .

push: build
	podman push $(IMG)

# the dashboard (frontend/, Vue + Vite + TypeScript) into web_dist/, which web.py serves
frontend:
	cd frontend && pnpm install --frozen-lockfile && pnpm build

# Python and frontend tests
test:
	pytest
	cd frontend && pnpm test

.PHONY: build push frontend test
