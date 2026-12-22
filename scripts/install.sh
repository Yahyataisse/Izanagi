#!/usr/bin/env bash
set -euo pipefail

echo "Installing Izanagi (Local-First AI Chat & Agent Platform)..."

if ! command -v docker >/dev/null 2>&1; then
  echo "Docker is required. Install Docker Desktop or Docker Engine first."
  exit 1
fi

if [ ! -f .env ]; then
  cp .env.example .env
  KEY=$(openssl rand -hex 32)
  sed -i.bak "s/^IZANAGI_ENCRYPTION_KEY=.*/IZANAGI_ENCRYPTION_KEY=${KEY}/" .env && rm -f .env.bak
fi

OS="$(uname -s)"
if [ "$OS" = "Darwin" ]; then
  echo "macOS detected: connecting containers to native host Ollama/MLX runtime."
  docker compose -f docker-compose.yml -f docker-compose.macos.yml up --build -d
elif command -v nvidia-smi >/dev/null 2>&1; then
  echo "NVIDIA GPU detected: starting with GPU profile."
  docker compose --profile gpu up --build -d
else
  echo "CPU mode detected: starting local Ollama container with CPU fallback."
  docker compose --profile local-ollama up --build -d
fi

echo "Izanagi is running at http://localhost:3000"
