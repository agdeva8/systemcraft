#!/bin/bash
set -e
cd /Users/deva/Documents/Projects/systemcraft
DOCKER_BUILDKIT=1 BUILDKIT_PROGRESS=plain docker build \
  -t sc/url-shortener-base:latest \
  -f infra/images/url_shortener/Dockerfile.base \
  . 2>&1 | tail -30
