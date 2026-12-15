#!/usr/bin/env bash
# Called under deploy.lock with a disposable archive checkout. The application
# itself ships in images. Never extract arbitrary repo files over the live app.
set +x
set -euo pipefail
umask 077

release=$(realpath "${1:?Missing release directory}")
app=$(realpath "${2:?Missing installation directory}")
built_site=${3:?Missing web build origin}
[[ "$release" != "$app" && -f "$app/.env.production" ]] || {
  echo "Use a separate release directory and an existing installation." >&2
  exit 1
}

# Read only these unquoted settings, with no shell expansion. Reject ambiguous
# spellings rather than allowing Compose and this installer to disagree.
domain=alchymine.com
frontend=
public_site=
declare -A seen
while IFS= read -r line || [[ -n "$line" ]]; do
  line=${line%$'\r'}
  if [[ "$line" =~ ^[[:space:]]*(export[[:space:]]+)?(DOMAIN|FRONTEND_URL|NEXT_PUBLIC_SITE_URL)([[:space:]]|=|:|$) ]]; then
    key=${BASH_REMATCH[2]}
    if [[ "$line" != "$key="* || -n "${seen[$key]:-}" ]]; then
      echo "Use one literal $key=value setting." >&2
      exit 1
    fi
    seen[$key]=1
    case "$key" in
      DOMAIN) domain=${line#*=} ;;
      FRONTEND_URL) frontend=${line#*=} ;;
      NEXT_PUBLIC_SITE_URL) public_site=${line#*=} ;;
    esac
  fi
done < "$app/.env.production"
if [[ ${#domain} -gt 249 || ! "$domain" =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$ ||
      "$built_site" != "https://$domain" ||
      "${public_site:-$built_site}" != "$built_site" ||
      "${frontend:-$built_site}" != "$built_site" ]]; then
  echo "DOMAIN, FRONTEND_URL and NEXT_PUBLIC_SITE_URL must match the released web origin." >&2
  exit 1
fi

nginx="$release/infrastructure/nginx"
for file in nginx.conf ssl-params.conf; do
  [[ -f "$nginx/$file" && ! -L "$nginx/$file" && ! -L "$app/infrastructure/nginx/$file" ]]
  sed -i "s/alchymine\\.com/$domain/g" "$nginx/$file"
  grep -Fq "/etc/letsencrypt/live/$domain/" "$nginx/$file"
done
# Check both rendered files in the running container before touching its bind
# mounts. All paths in the main config are absolute. No certificate is copied.
grep -Fq 'include /etc/nginx/conf.d/ssl-params.conf;' "$nginx/nginx.conf"
sed -e '/include \/etc\/nginx\/conf.d\/ssl-params.conf;/{
  r '"$nginx"'/ssl-params.conf
  d
}' "$nginx/nginx.conf" | docker exec -i alchymine-nginx sh -eu -c '
  candidate=$(mktemp)
  trap '\''rm -f "$candidate"'\'' EXIT
  cat > "$candidate"
  nginx -t -c "$candidate"
'

# GNU tar --overwrite preserves existing single-file bind mount inodes.
tar -C "$release" -cf - infrastructure docs/operations .env.production.example |
  tar -C "$app" -xf - --overwrite --no-same-owner
docker exec alchymine-nginx cat /etc/nginx/conf.d/ssl-params.conf |
  cmp -s - "$app/infrastructure/nginx/ssl-params.conf"
