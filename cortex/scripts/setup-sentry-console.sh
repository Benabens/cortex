#!/usr/bin/env bash
# Console /admin/sante : lecture des problèmes Sentry (facultatif). À lancer par Ben, dans un
# Terminal : le script ouvre la page des jetons, lit le jeton sans écho, le vérifie auprès de
# Sentry, le range dans le coffre Bitwarden (projet cortex) et le pose sur Railway.
#
#   bash cortex/scripts/setup-sentry-console.sh
#
# Options :
#   --dry-run     essai à blanc : n'ouvre rien, ne demande rien, n'écrit rien nulle part
#
# Le jeton est PERSONNEL et en lecture seule (droits event:read et project:read, rien d'autre).
# C'est un vrai secret : lu sans écho, envoyé à Sentry par l'entrée standard de curl et à Railway
# par --stdin, jamais affiché ni écrit sur disque. Seule exception : la CLI bws ne prend la valeur
# qu'en argument, elle est donc visible un instant dans la liste des processus de ce Mac (comme
# setup-posthog.sh). Sans jeton, la page santé garde le lien vers Sentry et dit ce qui manque ;
# les alertes Sentry par e-mail ne changent pas.
set -euo pipefail
export PATH="/opt/homebrew/bin:$HOME/.local/bin:$PATH"

APP_URL="https://app.cortexexam.com"
RW_PROJECT="d32e7d48-251b-437d-9f7a-b7a71ea58e5c"
RW_SERVICE="cortex-app"
RW_ENV="production"
BWS_PROJECT="abb5b554-dbbb-4ed4-b466-b50a01685bc5"   # coffre Bitwarden, projet cortex
SENTRY_ORG_SLUG="benabens"
SENTRY_PROJECT_SLUG="cortex-app"
SENTRY_API="https://de.sentry.io"                     # organisation hébergée en UE
SENTRY_TOKENS_PAGE="https://$SENTRY_ORG_SLUG.sentry.io/settings/account/api/auth-tokens/"

DRY=0
TOKEN=""

usage() { awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "${BASH_SOURCE[0]}"; }
info() { printf '   %s\n' "$1"; }
ok() { printf '   ✓ %s\n' "$1"; }
warn() { printf '   ⚠ %s\n' "$1"; }
ko() { printf '   ✗ %s\n' "$1"; }
valid_token() { [[ "$1" =~ ^sntryu_[A-Za-z0-9_+/=-]{20,}$ || "$1" =~ ^[a-f0-9]{64}$ ]]; }

# Range un secret du projet cortex dans le coffre (création ou mise à jour), sans l'afficher.
bws_put() {
  local name="$1" value="$2" id
  id="$(bwsr cortex -- bws secret list "$BWS_PROJECT" --output json 2>/dev/null | NAME="$name" node -e 'let s="";process.stdin.on("data",c=>s+=c).on("end",()=>{try{const r=JSON.parse(s).find(x=>x.key===process.env.NAME);if(r)process.stdout.write(r.id)}catch{}})' || true)"
  if [[ -n "$id" ]]; then bwsr cortex -- bws secret edit "$id" --value "$value" >/dev/null
  else bwsr cortex -- bws secret create "$name" "$value" "$BWS_PROJECT" >/dev/null; fi
}
rw_set() { railway variable set "$1" --stdin -p "$RW_PROJECT" -e "$RW_ENV" -s "$RW_SERVICE" "${@:2}" >/dev/null; }

for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY=1 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Option inconnue : $arg" >&2; usage; exit 2 ;;
  esac
done

printf '\n== Console /admin/sante : jeton Sentry en lecture seule ==\n'
info "Sentry → User settings → Personal Tokens → « Create New Token » : nom « Cortex console »,"
info "droits Project → Read et Issue & Event → Read, rien d'autre. Il commence par sntryu_."
if [[ "$DRY" -eq 1 ]]; then
  info "(ouvrirait : $SENTRY_TOKENS_PAGE)"
  info "(lirait le jeton sans écho, le vérifierait sur $SENTRY_API, le rangerait dans le coffre : SENTRY_API_TOKEN)"
  info "(railway variable set SENTRY_ORG=$SENTRY_ORG_SLUG SENTRY_PROJECT=$SENTRY_PROJECT_SLUG SENTRY_API_HOST=$SENTRY_API --skip-deploys, puis SENTRY_API_TOKEN --stdin)"
  exit 0
fi
if [[ ! -t 0 ]]; then
  echo "✗ À lancer dans un Terminal : le script attend le jeton au clavier (essai sans rien toucher : --dry-run)." >&2
  exit 1
fi

open "$SENTRY_TOKENS_PAGE" 2>/dev/null || warn "Page non ouverte, à ouvrir à la main : $SENTRY_TOKENS_PAGE"
while :; do
  printf '   Colle le jeton (sntryu_…, rien ne s'"'"'affiche) : '
  read -rs TOKEN || TOKEN=""
  printf '\n'
  TOKEN="$(printf '%s' "$TOKEN" | tr -d '[:space:]')"
  valid_token "$TOKEN" || { ko "Ce n'est pas un jeton personnel Sentry (sntryu_…). Pas le DSN."; continue; }
  code="$(printf 'Authorization: Bearer %s\n' "$TOKEN" | curl -s -o /dev/null -w '%{http_code}' -H @- "$SENTRY_API/api/0/projects/$SENTRY_ORG_SLUG/$SENTRY_PROJECT_SLUG/issues/?limit=1" || true)"
  [[ "$code" == 200 ]] && { ok "Sentry accepte le jeton (lecture des problèmes de $SENTRY_PROJECT_SLUG)."; break; }
  ko "Sentry répond $code : droits manquants (Issue & Event → Read, Project → Read) ou jeton faux. Recommence."
done

if command -v bwsr >/dev/null 2>&1; then
  bws_put SENTRY_API_TOKEN "$TOKEN" && ok "Jeton rangé dans le coffre (projet cortex)." || warn "Coffre non mis à jour : à ranger à la main."
else warn "bwsr introuvable : à ranger à la main dans le projet cortex."; fi
if printf '%s' "$SENTRY_ORG_SLUG" | rw_set SENTRY_ORG --skip-deploys \
  && printf '%s' "$SENTRY_PROJECT_SLUG" | rw_set SENTRY_PROJECT --skip-deploys \
  && printf '%s' "$SENTRY_API" | rw_set SENTRY_API_HOST --skip-deploys \
  && printf '%s' "$TOKEN" | rw_set SENTRY_API_TOKEN; then
  ok "Variables posées sur Railway, redéploiement lancé."
  info "Dans une dizaine de minutes : $APP_URL/admin/sante (connecté en propriétaire), panneau « Erreurs (Sentry) »."
else
  ko "Railway a refusé : railway login, puis relance le script."
fi
TOKEN=""
exit 0
