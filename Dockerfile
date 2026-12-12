# Pi 1.10.0 is installed in the image so later runs do not download it again.
FROM node:22-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends bash ca-certificates git \
  && rm -rf /var/lib/apt/lists/*

RUN npm install -g --no-audit --no-fund @earendil-works/pi-coding-agent@1.10.0 \
  && pi --version

WORKDIR /workspace
