#!/usr/bin/env bash
# Analytique produit PostHog (région UE, offre gratuite), guidé. À lancer par Ben, dans un
# Terminal : le script ouvre la bonne page, met dans le presse-papiers ce qu'il faut, demande
# de coller la clé du projet, puis la pose partout.
#
#   bash cortex/scripts/setup-posthog.sh
#
# Options :
#   --dry-run     essai à blanc : n'ouvre rien, ne copie rien, n'écrit rien nulle part
#   --etape=N     reprendre à l'étape N (1 projet et clé, 2 réglages de confidentialité,
#                 3 coffre Bitwarden, 4 Railway, 5 landing Vercel, 6 lecture pour la console
#                 /admin, 7 vérification)
#
# Chaque étape se passe : Entrée = faire, « s » = passer. Relançable sans risque.
#
# La clé de projet PostHog (« phc_… ») est PUBLIQUE par nature (elle part dans chaque page
# vue) : elle n'est pas un secret. Elle est quand même rangée dans le coffre Bitwarden
# (projet cortex) pour que work/deploy.sh de la landing la retrouve seul, et jamais versionnée.
#
# L'étape 6, elle, demande une clé PERSONNELLE (« phx_… », droit query:read) : un vrai secret,
# lue sans écho, rangée dans le coffre et dans Railway, jamais affichée ni écrite ailleurs.
set -euo pipefail
export PATH="/opt/homebrew/bin:$HOME/.local/bin:$PATH"

APP_URL="https://app.cortexexam.com"
LANDING_URL="https://cortexexam.com"
LANDING_REPO="$HOME/Projects/cortex/landing"
RW_PROJECT="d32e7d48-251b-437d-9f7a-b7a71ea58e5c"
RW_SERVICE="cortex-app"
RW_ENV="production"
BWS_PROJECT="abb5b554-dbbb-4ed4-b466-b50a01685bc5"   # coffre Bitwarden, projet cortex
PH_SIGNUP="https://eu.posthog.com/signup"
PH_PROJECT_SETTINGS="https://eu.posthog.com/settings/project"
PH_ORG_SETTINGS="https://eu.posthog.com/settings/organization"
PH_PERSONAL_KEYS="https://eu.posthog.com/settings/user-api-keys"
PH_PROJECT_ID="384886"
PH_API_HOST="https://eu.posthog.com"

unset KEY PROJECT_URL
DRY=0
FROM=1
KEY=""
PROJECT_URL=""
DONE=()
SKIPPED=()

usage() { sed -n '2,17p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; }
title() { printf '\n== %s ==\n' "$1"; }
info() { printf '   %s\n' "$1"; }
ok() { printf '   ✓ %s\n' "$1"; }
warn() { printf '   ⚠ %s\n' "$1"; }
ko() { printf '   ✗ %s\n' "$1"; }

go_or_skip() { # Entrée = faire (0), « s » = passer (1)
  [[ "$DRY" -eq 1 ]] && return 0
  printf '   Entrée = faire, s = passer : '
  local answer; read -r answer || answer=""
  [[ "$answer" != "s" && "$answer" != "S" ]]
}
wait_enter() { [[ "$DRY" -eq 1 ]] && return 0; printf '   %s (Entrée) ' "$1"; local x; read -r x || true; }
browse() {
  if [[ "$DRY" -eq 1 ]]; then info "(ouvrirait : $1)"; return 0; fi
  open "$1" 2>/dev/null || warn "Page non ouverte, à ouvrir à la main : $1"
}
clip() {
  if [[ "$DRY" -eq 1 ]]; then info "(copierait : $1)"; return 0; fi
  if printf '%s' "$1" | pbcopy 2>/dev/null; then info "Dans le presse-papiers : $1"; else info "À taper : $1"; fi
}
should_run() { [[ "$1" -ge "$FROM" ]]; }
valid_key() { [[ "$1" =~ ^phc_[A-Za-z0-9]{10,}$ ]]; }
valid_personal_key() { [[ "$1" =~ ^phx_[A-Za-z0-9_-]{20,}$ ]]; }

# Range un secret du projet cortex dans le coffre (création ou mise à jour), sans l'afficher.
bws_put() {
  local name="$1" value="$2" id
  id="$(bwsr cortex -- bws secret list "$BWS_PROJECT" --output json 2>/dev/null | NAME="$name" node -e 'let s="";process.stdin.on("data",c=>s+=c).on("end",()=>{try{const r=JSON.parse(s).find(x=>x.key===process.env.NAME);if(r)process.stdout.write(r.id)}catch{}})' || true)"
  if [[ -n "$id" ]]; then bwsr cortex -- bws secret edit "$id" --value "$value" >/dev/null
  else bwsr cortex -- bws secret create "$name" "$value" "$BWS_PROJECT" >/dev/null; fi
}

# La clé de projet déjà connue (coffre Bitwarden), pour reprendre à une étape > 1 sans la recoller.
known_key() {
  command -v bwsr >/dev/null 2>&1 || return 0
  bwsr cortex -- sh -c 'printf %s "${NEXT_PUBLIC_POSTHOG_KEY:-}"' 2>/dev/null || true
}

for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY=1 ;;
    --etape=*) FROM="${arg#--etape=}" ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Option inconnue : $arg" >&2; usage; exit 2 ;;
  esac
done
if [[ "$DRY" -eq 0 && ! -t 0 ]]; then
  echo "✗ À lancer dans un Terminal : le script attend des saisies au clavier (essai sans rien toucher : --dry-run)." >&2
  exit 1
fi
[[ "$DRY" -eq 1 ]] && info "Essai à blanc : rien n'est ouvert, copié ni écrit."

# ── 1. Projet PostHog (région UE) et clé ─────────────────────────────────────
if should_run 1; then
  title "1. Projet PostHog en région UE, et sa clé"
  info "Crée le compte en choisissant la région « EU » (eu.posthog.com), puis un projet « Cortex »."
  info "La clé est dans Settings → Project → « Project API key » (commence par phc_)."
  if go_or_skip; then
    clip "Cortex"
    browse "$PH_SIGNUP"
    wait_enter "Compte et projet créés ?"
    browse "$PH_PROJECT_SETTINGS"
    if [[ "$DRY" -eq 1 ]]; then
      KEY="phc_EssaiABlanc0000000000"
    else
      while :; do
        printf '   Colle la Project API key (phc_…) : '
        read -r KEY || KEY=""
        KEY="$(printf '%s' "$KEY" | tr -d '[:space:]')"
        valid_key "$KEY" && break
        ko "Ce n'est pas une clé de projet (phc_ suivi de lettres et chiffres). Pas une « Personal API key » (phx_)."
      done
      printf "   Adresse du projet, pour le lien de la console /admin (ex. https://eu.posthog.com/project/12345), Entrée pour passer : "
      read -r PROJECT_URL || PROJECT_URL=""
      [[ -z "$PROJECT_URL" || "$PROJECT_URL" =~ ^https://eu\.posthog\.com/project/[0-9]+/?$ ]] || { warn "Adresse ignorée (format inattendu)."; PROJECT_URL=""; }
    fi
    ok "Clé reçue."
    DONE+=("projet PostHog")
  else SKIPPED+=("projet PostHog"); fi
fi
[[ -z "$KEY" && "$DRY" -eq 0 ]] && KEY="$(known_key)"

# ── 2. Réglages de confidentialité ───────────────────────────────────────────
if should_run 2; then
  title "2. Réglages de confidentialité (ce que promet la politique de cortexexam.com)"
  info "Dans Settings → Project : activer « Discard client IP data » ; rétention des données : 12 mois au plus."
  info "Dans Settings → Organization : accepter le DPA (accord de sous-traitance)."
  if go_or_skip; then
    browse "$PH_PROJECT_SETTINGS"
    wait_enter "IP ignorée et rétention réglée ?"
    browse "$PH_ORG_SETTINGS"
    wait_enter "DPA accepté ?"
    DONE+=("confidentialité")
  else SKIPPED+=("confidentialité"); fi
fi

need_key() { valid_key "$KEY" || { ko "Pas de clé : reprends à l'étape 1 (--etape=1)."; return 1; }; }

# ── 3. Coffre Bitwarden (projet cortex) ──────────────────────────────────────
if should_run 3; then
  title "3. Coffre Bitwarden : NEXT_PUBLIC_POSTHOG_KEY dans le projet cortex"
  info "Pour que le déploiement de la landing la retrouve seul (work/deploy.sh)."
  if go_or_skip && need_key; then
    if [[ "$DRY" -eq 1 ]]; then info "(bws secret create NEXT_PUBLIC_POSTHOG_KEY … dans le projet cortex, ou edit si elle existe)"
    elif ! command -v bwsr >/dev/null 2>&1; then warn "bwsr introuvable : à ranger à la main dans le projet cortex."
    else
      id="$(bwsr cortex -- bws secret list "$BWS_PROJECT" --output json 2>/dev/null | node -e 'let s="";process.stdin.on("data",c=>s+=c).on("end",()=>{try{const r=JSON.parse(s).find(x=>x.key==="NEXT_PUBLIC_POSTHOG_KEY");if(r)process.stdout.write(r.id)}catch{}})' || true)"
      if [[ -n "$id" ]]; then
        bwsr cortex -- bws secret edit "$id" --value "$KEY" >/dev/null && ok "Clé mise à jour dans le coffre."
      else
        bwsr cortex -- bws secret create NEXT_PUBLIC_POSTHOG_KEY "$KEY" "$BWS_PROJECT" >/dev/null && ok "Clé rangée dans le coffre."
      fi
    fi
    DONE+=("coffre")
  else SKIPPED+=("coffre"); fi
fi

# ── 4. Railway (app.cortexexam.com) ──────────────────────────────────────────
if should_run 4; then
  title "4. Railway : variables de l'app (redéploiement automatique, ≈ 8 min avec la CI)"
  if go_or_skip && need_key; then
    if [[ "$DRY" -eq 1 ]]; then info "(railway variable set NEXT_PUBLIC_POSTHOG_KEY --stdin, puis ADMIN_POSTHOG_URL si donnée)"
    else
      if [[ -n "$PROJECT_URL" ]]; then
        printf '%s' "$PROJECT_URL" | railway variable set ADMIN_POSTHOG_URL --stdin -p "$RW_PROJECT" -e "$RW_ENV" -s "$RW_SERVICE" --skip-deploys >/dev/null && ok "ADMIN_POSTHOG_URL posée."
      fi
      # La dernière pose redéploie (sans --skip-deploys) : la clé est lue au démarrage.
      printf '%s' "$KEY" | railway variable set NEXT_PUBLIC_POSTHOG_KEY --stdin -p "$RW_PROJECT" -e "$RW_ENV" -s "$RW_SERVICE" >/dev/null \
        && ok "NEXT_PUBLIC_POSTHOG_KEY posée, redéploiement lancé." || ko "Railway a refusé : railway login, puis relance avec --etape=4."
    fi
    DONE+=("Railway")
  else SKIPPED+=("Railway"); fi
fi

# ── 5. Landing (cortexexam.com, Vercel) ──────────────────────────────────────
if should_run 5; then
  title "5. Landing : variable Vercel et redéploiement avec la mesure des visites"
  if go_or_skip && need_key; then
    out="$LANDING_REPO/work/tmp-lock/vercel-out"
    if [[ "$DRY" -eq 1 ]]; then info "(vercel env add NEXT_PUBLIC_POSTHOG_KEY production, puis sh work/deploy.sh)"
    else
      if [[ -f "$out/.vercel/project.json" ]]; then
        (cd "$out" && vercel env rm NEXT_PUBLIC_POSTHOG_KEY production --yes >/dev/null 2>&1 || true
         printf '%s' "$KEY" | vercel env add NEXT_PUBLIC_POSTHOG_KEY production >/dev/null 2>&1) && ok "Variable posée sur le projet Vercel." || warn "Variable Vercel non posée (sans effet sur le site : la clé est injectée au déploiement)."
      fi
      (cd "$LANDING_REPO" && git checkout -q main && git pull -q --ff-only && NEXT_PUBLIC_POSTHOG_KEY="$KEY" sh work/deploy.sh) && ok "Landing redéployée avec ph.js." || ko "Déploiement de la landing en échec : relance avec --etape=5."
    fi
    DONE+=("landing")
  else SKIPPED+=("landing"); fi
fi

# ── 6. Lecture pour la console /admin (clé personnelle) ─────────────────────
if should_run 6; then
  title "6. Console /admin : clé personnelle PostHog en lecture (visiteurs, référents, sources)"
  info "Settings → Personal API keys → « Create personal API key » : nom « Cortex console »,"
  info "accès limité au projet Cortex ($PH_PROJECT_ID), un seul droit : Query → Read. Commence par phx_."
  info "Sans elle, /admin/acquisition garde les chiffres de la base et dit ce qui manque."
  if go_or_skip; then
    browse "$PH_PERSONAL_KEYS"
    if [[ "$DRY" -eq 1 ]]; then
      info "(lirait la clé sans écho, la rangerait dans le coffre : POSTHOG_PERSONAL_API_KEY)"
      info "(railway variable set POSTHOG_PROJECT_ID=$PH_PROJECT_ID et POSTHOG_API_HOST=$PH_API_HOST --skip-deploys, puis POSTHOG_PERSONAL_API_KEY --stdin)"
    else
      PKEY=""
      while :; do
        printf '   Colle la Personal API key (phx_…, rien ne s'"'"'affiche) : '
        read -rs PKEY || PKEY=""
        printf '\n'
        PKEY="$(printf '%s' "$PKEY" | tr -d '[:space:]')"
        valid_personal_key "$PKEY" && break
        ko "Ce n'est pas une clé personnelle (phx_ suivi de lettres et chiffres). Pas la clé de projet (phc_)."
      done
      if command -v bwsr >/dev/null 2>&1; then
        bws_put POSTHOG_PERSONAL_API_KEY "$PKEY" && ok "Clé rangée dans le coffre (projet cortex)." || warn "Coffre non mis à jour : à ranger à la main."
      else warn "bwsr introuvable : à ranger à la main dans le projet cortex."; fi
      printf '%s' "$PH_PROJECT_ID" | railway variable set POSTHOG_PROJECT_ID --stdin -p "$RW_PROJECT" -e "$RW_ENV" -s "$RW_SERVICE" --skip-deploys >/dev/null \
        && printf '%s' "$PH_API_HOST" | railway variable set POSTHOG_API_HOST --stdin -p "$RW_PROJECT" -e "$RW_ENV" -s "$RW_SERVICE" --skip-deploys >/dev/null \
        && printf '%s' "$PKEY" | railway variable set POSTHOG_PERSONAL_API_KEY --stdin -p "$RW_PROJECT" -e "$RW_ENV" -s "$RW_SERVICE" >/dev/null \
        && ok "Variables de lecture posées sur Railway, redéploiement lancé." || ko "Railway a refusé : railway login, puis relance avec --etape=6."
      PKEY=""
    fi
    DONE+=("lecture console")
  else SKIPPED+=("lecture console"); fi
fi

# ── 7. Vérification ──────────────────────────────────────────────────────────
if should_run 7; then
  title "7. Vérification"
  if [[ "$DRY" -eq 1 ]]; then info "(attendrait que $APP_URL/api/ph réponde 200, puis $LANDING_URL/ph.js)"
  else
    info "Attente du redéploiement de l'app (jusqu'à 15 min)…"
    code=""
    for _ in $(seq 1 90); do
      code="$(curl -s -o /dev/null -w '%{http_code}' "$APP_URL/api/ph" || true)"
      [[ "$code" == 200 ]] && break
      sleep 10
    done
    [[ "$code" == 200 ]] && ok "App : /api/ph rend la configuration." || warn "App : /api/ph répond $code (redéploiement pas fini ? relance avec --etape=7)."
    lcode="$(curl -s -o /dev/null -w '%{http_code}' "$LANDING_URL/ph.js" || true)"
    [[ "$lcode" == 200 ]] && ok "Landing : ph.js en ligne." || warn "Landing : ph.js répond $lcode."
    info "Ouvre $LANDING_URL dans un navigateur sans Do Not Track : l'événement landing_viewed doit apparaître dans PostHog → Activity."
    info "Puis $APP_URL/admin/acquisition (connecté en propriétaire) : la tuile Visiteurs doit afficher un nombre, plus « PostHog non branché »."
  fi
fi

printf '\nFait : %s\n' "${DONE[*]:-rien}"
# bash 3.2 (macOS) tient un tableau vide pour non défini sous « set -u » : test par la forme ${…+…}.
[[ -n "${SKIPPED[*]+x}" && -n "${SKIPPED[*]:-}" ]] && printf 'Passé : %s\n' "${SKIPPED[*]}"
KEY=""
exit 0
