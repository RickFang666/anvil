#!/bin/sh
# Entrypoint of the Anvil Docker image: runs the published CLI from /app.
#
# `anvil ui` and `anvil demo --ui` refuse to listen beyond loopback without a --token, and inside a
# container every published port is beyond loopback. So when the command is `ui`, or `demo` with
# `--ui`, and --host names anything other than loopback, and no --token was given, this mints a
# random token for the run, says where to open the client with it, and passes it on. An explicit
# --token, or a loopback --host, is left exactly as given.
set -eu

cli=/app/node_modules/@anvil-agent/cli/dist/bin/anvil.js

if [ "$#" -eq 0 ]; then
	exec node "$cli"
fi

wants_ui=0
if [ "$1" = "ui" ]; then
	wants_ui=1
fi
if [ "$1" = "demo" ]; then
	for arg in "$@"; do
		if [ "$arg" = "--ui" ]; then
			wants_ui=1
		fi
	done
fi

if [ "$wants_ui" = "1" ]; then
	has_token=0
	host=""
	port="8788"
	previous=""
	for arg in "$@"; do
		if [ "$arg" = "--token" ]; then
			has_token=1
		fi
		if [ "$previous" = "--host" ]; then
			host="$arg"
		fi
		if [ "$previous" = "--port" ]; then
			port="$arg"
		fi
		previous="$arg"
	done
	case "$host" in
		127.0.0.1 | localhost | ::1 | "")
			;;
		*)
			if [ "$has_token" = "0" ]; then
				token="$(node -e 'process.stdout.write(require("node:crypto").randomBytes(24).toString("hex"))')"
				echo "[anvil] --host $host is not loopback and no --token was given; generated one for this run" >&2
				if [ "$port" != "0" ]; then
					echo "[anvil] open http://localhost:$port/app/?token=$token" >&2
				else
					echo "[anvil] the client URL printed below needs ?token=$token" >&2
				fi
				exec node "$cli" "$@" --token "$token"
			fi
			;;
	esac
fi

exec node "$cli" "$@"
