# Security Policy

## Supported Versions

Security fixes are provided for the latest release and the `main` branch.

| Version | Supported |
| --- | --- |
| `main` / latest release | Yes |
| Older commits | No |

## Reporting a Vulnerability

If you discover a security vulnerability in **Piko**, please **do not** open a public GitHub issue.

Instead, report it privately using GitHub Security Advisories:

- Open a private report at: [https://github.com/rfkisctt/Piko/security/advisories/new](https://github.com/rfkisctt/Piko/security/advisories/new)

Please include:
- A clear description of the issue and potential impact
- Steps to reproduce or a minimal proof of concept
- Any suggested fix or mitigation, if available

You can expect an initial response acknowledging your report within a few days. Once verified, we will work on a fix and coordinate disclosure responsibly.

## Security Model Notes

- **Local-only agent listener:** Piko's agent event server binds exclusively to `127.0.0.1:47823` (loopback) and does not expose any external network listener.
- **On-device storage:** Preferences, clipboard history, reminders, money entries, and API keys/tokens stay locally on your machine.
- **Offline OCR & capture:** Screen OCR uses Windows' built-in offline OCR engine; Liquid Glass backdrop capture runs locally via Windows APIs and never transmits screen pixels over the network.
