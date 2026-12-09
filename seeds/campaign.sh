#!/bin/sh
# usage: campaign.sh <stars> <count> "query" ...   (adds the top new, non-junk repos for each topic)
S=$1; N=$2; shift 2
for q in "$@"; do
  echo "=== $q"
  pond discover "$q" --stars "$S" -n "$N" --add -j 3 --by claude 2>&1 | grep -E "^(added|failed)"
done
