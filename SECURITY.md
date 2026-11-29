# Security

## Reporting a problem

Please report vulnerabilities privately through GitHub's
"Report a vulnerability" option on this repository rather than in a public
issue. Include steps to reproduce if you can.

## Protections

- End-to-end encryption: group secrets never reach the server; all messages
  and file data are encrypted with AES-256-GCM on the device.
- Joining by code needs approval on a device that is already in the group, and
  codes are short-lived and single use.
- The server stores no files, names or messages, and validates every control
  message it receives.
- Rate limits and connection limits per client address, size limits on every
  message, and disconnection of clients that flood others.
- Strict Content Security Policy, no third-party scripts, HSTS on HTTPS, and
  framing disabled.
