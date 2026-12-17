#!/usr/bin/env bash
set -e
cd "$(dirname "$0")"
NODE_ENV=${NODE_ENV:-production}
PORT=${PORT:-3000}
export NODE_ENV PORT
npm start
