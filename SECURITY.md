# Security Policy

## Core Safeguards

- Only paired Telegram user IDs can execute remote commands or approve actions.
- High-risk operations (destructive file deletes, shell commands, payments, outbound messages) pause for explicit approval — with negation-aware matching to reduce false positives.
- External web content, workspace files, and inbound WhatsApp/Email messages are wrapped inside `<untrusted_data>` delimiters.
- The code execution sandbox never mounts the Docker socket and never runs in privileged mode.
- API keys, bot tokens, SMTP passwords, and webhook secrets are encrypted at rest with **AES-256-GCM** and redacted from audit logs.
- Optional webhook verification tokens (`hub.verify_token` for WhatsApp and `x-webhook-secret` for Email) protect inbound endpoints.

## Reporting a Vulnerability

Please report security issues privately through GitHub Security Advisories at https://github.com/Yahyataisse rather than opening a public issue.
