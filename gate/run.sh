#!/usr/bin/env bash
# Really build or pull one shard of the sample, and record what happens.
set -u
shard=$1 total=$2; mkdir -p out logs
DEAD='does not have a Release file|404 +Not Found|Could not resolve host: mirrorlist|Cannot find a valid baseurl'
GONE='not found|manifest unknown|not exist'
jq -c "to_entries[] | select(.key % $total == $shard)" gate/sample.json | while read -r row; do
  n=$(jq .key <<<"$row"); g() { jq -r ".value.$1" <<<"$row"; }
  rule=$(g rule) image=$(g image) path=$(g path)
  if [ "$rule" = image-gone ]; then
    if docker pull -q "$image" >"logs/$n-full.log" 2>&1 </dev/null; then full=passed; elif grep -qE "$GONE" "logs/$n-full.log"; then full=confirmed; else full=other; fi
    alone=$full
  else
    git init -q "src$n" && git -C "src$n" fetch -q --depth 1 "https://github.com/$(g repo)" "$(g sha)" && git -C "src$n" checkout -q FETCH_HEAD
    full=other
    for ctx in "src$n" "$(dirname "src$n/$path")"; do
      timeout 200 docker build --progress plain -f "src$n/$path" "$ctx" >"logs/$n-full.log" 2>&1 </dev/null; code=$?
      if [ $code = 0 ]; then full=passed; break; elif grep -qE "$DEAD" "logs/$n-full.log"; then full=confirmed; break; elif [ $code = 124 ]; then full=timeout; fi
    done
    case "$image" in centos*) cmd='yum install -y which';; *) cmd='apt-get update';; esac
    if [ "$rule" = packages-gone ]; then alone=n/a
    elif timeout 100 docker run --rm --entrypoint sh -u 0 "$image" -c "$cmd" >"logs/$n-alone.log" 2>&1 </dev/null; then alone=passed
    elif grep -qE "$DEAD" "logs/$n-alone.log"; then alone=confirmed; else alone=other; fi
    rm -rf "src$n"
  fi
  jq -c --arg f "$full" --arg a "$alone" '.value + {n: .key, full: $f, alone: $a}' <<<"$row" >"out/$n.json"
  docker system prune -af >/dev/null 2>&1
done
