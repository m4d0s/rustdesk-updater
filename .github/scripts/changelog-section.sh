#!/bin/sh
# Prints the body of the "## <version>" section of CHANGELOG.md
# (up to the next "## " heading). Usage: changelog-section.sh v1.3.2
v="$1"
file="${2:-CHANGELOG.md}"
awk -v v="$v" '
	/^## / {
		if (found) exit
		h = $2
		if (h == v) { found = 1; next }
	}
	found { print }
' "$file" | sed -e '/./,$!d' | sed -e :a -e '/^\n*$/{$d;N;ba' -e '}'
