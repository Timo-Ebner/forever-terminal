#!/bin/bash
# Double-click (macOS) or run ./start.command: starts the local server and opens the terminal in your browser.
cd "$(dirname "$0")"
( sleep 1; open "http://127.0.0.1:8765" ) &
exec python3 server.py --port 8765
