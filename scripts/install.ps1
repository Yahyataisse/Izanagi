$ErrorActionPreference = "Stop"
Write-Host "Installing Izanagi (Local-First AI Chat & Agent Platform)..."

if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
  throw "Docker Desktop is required. Install Docker Desktop with WSL2 backend first."
}

if (-not (Test-Path ".env")) {
  Copy-Item ".env.example" ".env"
  $bytes = New-Object byte[] 32
  [System.Security.Cryptography.RandomNumberGenerator]::Fill($bytes)
  $key = ($bytes | ForEach-Object { $_.ToString("x2") }) -join ""
  (Get-Content ".env") -replace '^IZANAGI_ENCRYPTION_KEY=.*', "IZANAGI_ENCRYPTION_KEY=$key" | Set-Content ".env"
}

if (Get-Command nvidia-smi -ErrorAction SilentlyContinue) {
  docker compose --profile gpu up --build -d
} else {
  docker compose --profile local-ollama up --build -d
}

Write-Host "Izanagi is running at http://localhost:3000"
