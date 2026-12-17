#!/bin/bash
# Fetches one page chosen by hand, shows what it says about mail addresses, and
# prints the observation to record. Sends a generic browser User-Agent, never one
# that identifies this forum. Store domains, never full addresses.
# Usage: registry/read-page.sh <url>     Set CURL_EXTRA=--http1.1 if HTTP/2 fails.

url="$1"; [ -z "$url" ] && { echo "Usage: registry/read-page.sh <url>" >&2; exit 1; }
agent='Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
when=$(date -u +%FT%TZ); body=$(mktemp); trap 'rm -f "$body"' EXIT
meta=$(curl $CURL_EXTRA -sS -L -m 25 -A "$agent" -H 'Accept: text/html,application/xhtml+xml;q=0.9,*/*;q=0.8' \
  -H 'Accept-Language: en-US,en;q=0.9' -o "$body" -w '%{http_code}|%{remote_ip}|%{url_effective}' "$url" 2>/dev/null)
IFS='|' read -r status ip final <<< "$meta"

python3 -I - "$body" "$url" "$when" "$status" "$ip" "$final" <<'P'
import html, json, re, sys
path, url, when, status, ip, final = sys.argv[1:]
raw = open(path, 'rb').read().decode('utf8', 'replace')
title = re.search(r'<title[^>]*>(.*?)</title>', raw, re.S | re.I)
print(f'status {status}, final {final}')
print('title:', html.unescape(title[1]).strip()[:100] if title else None)

# 64:ff9b:: is a translated IPv4 address, so record the real one.
nat = re.fullmatch(r'64:ff9b::([0-9a-f]{1,4}):([0-9a-f]{1,4})', ip, re.I)
if nat:
    a, b = int(nat[1], 16), int(nat[2], 16)
    ip = f'{a >> 8}.{a & 255}.{b >> 8}.{b & 255}'

found = set(re.findall(r'mailto:([^"\'?\s>]+)', raw))
for value in re.findall(r'data-cfemail="([0-9a-f]+)"', raw):
    data = bytes.fromhex(value)
    found.add(bytes(byte ^ data[0] for byte in data[1:]).decode('latin1'))
text = re.sub(r'<script.*?</script>|<style.*?</style>', '', raw, flags=re.S | re.I)
text = html.unescape(re.sub(r'<[^>]+>', ' ', text))
for match in re.findall(r"[\w.+'-]+\s?(?:@|\[at\]|\(at\))\s?[\w-]+(?:\.[\w-]+)+", text):
    found.add(match)
print('addresses:', sorted(found)[:12] or 'none, read the page yourself: try the contact links, and note that some sites write addresses backwards')
links = sorted({link for link in re.findall(r'href=["\']([^"\'#]+)', raw) if re.search(r'contact|kontakt|contacto|impressum|imprint', link, re.I)})
print('contact links:', links[:6])

row = {'observedAt': when, 'type': 'page', 'name': url, 'found': False, 'value': 'SET: what the page showed'}
if status.isdigit() and int(status): row['status'] = int(status)
if ip: row['ip'] = ip
print('observation:', json.dumps(row))
P
