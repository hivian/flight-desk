# Security policy

Flight Desk can place orders on a real brokerage account. Please report anything that could let someone else read the
account, place, change or cancel an order, or bypass the desk password.

## Reporting a vulnerability

Use GitHub's private reporting: **Security › Report a vulnerability** on this repository. Do not open a public issue.

Please include the version (commit), the steps to reproduce and what an attacker would gain. You will get an answer
within a week. Fixes are released as soon as they are ready, and the report is credited unless you prefer otherwise.

## How the desk is meant to run

- The engine listens on `127.0.0.1` only. Do not expose it to the internet. To reach it from another device, put it
  behind a VPN or a reverse proxy with authentication, and add its host name to `DESK_ALLOWED_HOSTS`.
- Set a desk password (`npm run set-password`) before you connect a live account; the live account does not open
  without one. The password is hashed with scrypt; a session lasts 12 hours, and the login locks for a minute after
  5 failed attempts. Requests whose host or origin is not the machine are refused.
- The live account needs the password and an explicit confirmation. There is no automatic trading. An order prepared
  on one account never goes to the other; a resend is checked again and never duplicated.
- IB Gateway's ports and its VNC window are bound to `127.0.0.1` in `gateway/docker-compose.yml`. Keep them there.
- Secrets live in `.env` files and `gateway/secrets`, all ignored by git. Never commit them.
- Hermes, the AI assistant, reads the desk through a token-protected MCP endpoint and has no tool that places, changes
  or cancels an order on the account.

## Supported versions

Only the latest commit on `main` is supported.
