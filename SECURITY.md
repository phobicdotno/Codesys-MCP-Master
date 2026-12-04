# Security

## Reporting a vulnerability

Please do not open a public issue for a security problem.

Use GitHub's private reporting instead: on the repository page open **Security**, then **Report a vulnerability**
(direct link: https://github.com/phobicdotno/Codesys-MCP-Master/security/advisories/new). Only the maintainer sees
the report. You get an answer there, and the fix and the advisory are prepared in the same place.

Helpful in a report: the version or commit, what an attacker needs (access to the MCP client, a crafted project
file, a file on disk, a network position), and the steps that show the effect.

## Scope

This server runs on an engineering PC and drives a local CODESYS installation with the rights of the user who
started it. By design, a client that may call its tools can change PLC projects, run CODESYS scripts and, when
told to, go online on a controller. Reports are most useful when they show something beyond that: a way to reach
those actions without being the MCP client, a tool argument that escapes its intended target (path, script or
command injection), or secrets that end up in logs or files.

## Credentials

No login is built into the server. PLC credentials come from tool arguments or from the environment of the MCP
server (`CODESYS_DEVICE_USER` / `CODESYS_DEVICE_PASSWORD` for the online login, `CODESYS_SSH_*` for SSH). Prefer the
environment: a password passed as a tool argument is part of the conversation with the model.

## Supported versions

Fixes go into `main` and the next npm release. Older releases are not patched.
