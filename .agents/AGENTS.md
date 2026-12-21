# Agent Guide

## Project map

- `frontend/`: Angular app
- `backend/`: Node service for voice and tool endpoints

## Verification

- Full local check: `make check`

## Project boundaries

- Resolve local secrets through the workspace vault env runner; do not create local `.env` files in this workspace.
- Never print or copy secret values.
