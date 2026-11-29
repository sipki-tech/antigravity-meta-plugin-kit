# Security Policy

## Supported Versions

Security fixes are applied to the latest minor release on `main`:

| Version | Supported |
| --- | --- |
| `0.1.x` | Yes |

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.

Instead, report vulnerabilities privately via GitHub Security Advisories:

- https://github.com/TODO-owner/{{name}}/security/advisories/new

Include reproduction steps, affected files or scripts, and potential impact.

## Security Model

- Zero external runtime dependencies (Node.js `>= 20` built-ins only).
- Never commit credentials, `.env` files, or literal tokens.
