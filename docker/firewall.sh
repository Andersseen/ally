#!/bin/sh
# Loads the rules in one step and then does nothing. If they do not load, it stops,
# and the runner that shares this network does not start.
set -eu
nft -f /etc/ally/firewall.nft
echo 'Private networks blocked.'
trap 'exit 0' TERM INT
while :; do
  sleep 3600 &
  wait $!
done
