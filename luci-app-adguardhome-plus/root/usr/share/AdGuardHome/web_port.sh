#!/bin/sh
# Print the web UI port from an AdGuardHome YAML configuration.
# Exits non-zero when the file has no usable http.address entry.

config=$1

awk '
	BEGIN {
		top = -1
	}
	{
		sub(/\r$/, "")
	}
	/^[ \t]*$/ || /^[ \t]*#/ {
		next
	}
	!in_http {
		if ($0 == "http:" || $0 == "http: {}")
			in_http = 1
		next
	}
	/^[^ \t]/ {
		exit 1
	}
	{
		indent = match($0, /[^ \t]/) - 1
		if (top == -1)
			top = indent
		if (indent != top)
			next
		if (!sub(/^[ \t]+address:[ \t]*/, ""))
			next
		line = $0
		sub(/[ \t]+#.*$/, "", line)
		sub(/[ \t]+$/, "", line)
		quote = substr(line, 1, 1)
		if (quote == "\047" || quote == "\"") {
			if (substr(line, length(line)) != quote)
				exit 1
			line = substr(line, 2, length(line) - 2)
		}
		if (!match(line, /:[0-9]+$/))
			exit 1
		port = substr(line, RSTART + 1)
		if (port + 0 < 1 || port + 0 > 65535)
			exit 1
		found = 1
		print port
		exit 0
	}
	END {
		if (!found)
			exit 1
	}
' "$config"
