# Troubleshooting

- **Ollama unreachable from Docker**: On Linux use `--profile local-ollama`; on macOS use `docker-compose.macos.yml` so containers reach `host.docker.internal:11434`.
- **Telegram polling conflict (409)**: Ensure no webhook is registered and only one Izanagi instance is polling with the same bot token.
- **Model marked Too Large**: Pick a smaller quantization (`Q4_K_M` or `IQ4_XS`) or enable partial GPU/RAM offload.
