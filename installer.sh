#!/usr/bin/env bash
# Installe / met à jour plan-me sur le VPS, servi sur https://courtside-basket.fr/planning
# derrière le Traefik existant de n8n (réseau n8n_default).
#
# Sur le serveur, en root :
#   curl -fsSL https://raw.githubusercontent.com/hellone/plan-me/main/installer.sh | bash
# ou, depuis un clone du projet :
#   bash installer.sh
#
# Le script ne touche ni à Traefik, ni à n8n, ni à /opt/courtside.
set -euo pipefail

REPO_URL="${REPO_URL:-https://github.com/hellone/plan-me.git}"
BRANCH="${BRANCH:-main}"
APP_DIR="${APP_DIR:-/opt/plan-me}"
COMPOSE_FILE="docker-compose.traefik.yml"
NETWORK="n8n_default"
DOMAIN="courtside-basket.fr"

say()  { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
ok()   { printf '\033[1;32m  ✓ %s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m  ! %s\033[0m\n' "$*"; }
die()  { printf '\033[1;31m  ✗ %s\033[0m\n' "$*" >&2; exit 1; }

# ---------- 1. Prérequis ----------
say "Vérification des prérequis"
[ "$(id -u)" -eq 0 ] || die "Lancez ce script en root (ou avec sudo)."
command -v docker >/dev/null || die "Docker n'est pas installé."
docker compose version >/dev/null 2>&1 || die "Le plugin 'docker compose' est absent."
command -v git >/dev/null || { warn "git absent, installation"; apt-get update -qq && apt-get install -y -qq git; }
command -v curl >/dev/null || { apt-get update -qq && apt-get install -y -qq curl; }
docker network inspect "$NETWORK" >/dev/null 2>&1 || die "Le réseau Docker '$NETWORK' (Traefik de n8n) est introuvable."
ok "Docker $(docker --version | awk '{print $3}' | tr -d ,), réseau $NETWORK présent"

# Noms d'entrypoint / certresolver utilisés par le Traefik existant (à titre informatif)
TRAEFIK_CT="$(docker ps --format '{{.Names}} {{.Image}}' | awk '/traefik/{print $1; exit}')"
if [ -n "$TRAEFIK_CT" ]; then
  ARGS="$(docker inspect "$TRAEFIK_CT" --format '{{join .Args " "}} {{join .Config.Cmd " "}}' 2>/dev/null || true)"
  echo "$ARGS" | grep -q 'entrypoints.websecure'       && ok "Traefik : entrypoint websecure"       || warn "Entrypoint 'websecure' non trouvé dans $TRAEFIK_CT : vérifiez $COMPOSE_FILE"
  echo "$ARGS" | grep -q 'certificatesresolvers.mytlschallenge' && ok "Traefik : certresolver mytlschallenge" || warn "Certresolver 'mytlschallenge' non trouvé dans $TRAEFIK_CT : vérifiez $COMPOSE_FILE"
else
  warn "Aucun conteneur Traefik détecté"
fi

# Un conteneur 'plan-me' qui ne viendrait pas de ce projet ?
if docker ps -a --format '{{.Names}}' | grep -qx plan-me; then
  PROJ="$(docker inspect plan-me --format '{{index .Config.Labels "com.docker.compose.project"}}' 2>/dev/null || true)"
  [ "$PROJ" = "plan-me" ] || die "Un conteneur 'plan-me' existe déjà (projet compose : '${PROJ:-aucun}'). Arrêt par prudence."
  ok "Conteneur plan-me existant : mise à jour"
fi

# ---------- 2. Récupération du code ----------
say "Récupération du code dans $APP_DIR"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" 2>/dev/null && pwd || echo /nonexistent)"
if [ -f "$SCRIPT_DIR/$COMPOSE_FILE" ] && [ "$SCRIPT_DIR" != "$APP_DIR" ]; then
  mkdir -p "$APP_DIR"
  cp -a "$SCRIPT_DIR/." "$APP_DIR/"
  ok "Copié depuis $SCRIPT_DIR"
elif [ -d "$APP_DIR/.git" ]; then
  git -C "$APP_DIR" fetch -q origin "$BRANCH"
  git -C "$APP_DIR" reset -q --hard "origin/$BRANCH"
  ok "Mis à jour ($(git -C "$APP_DIR" rev-parse --short HEAD))"
elif [ -f "$APP_DIR/$COMPOSE_FILE" ]; then
  ok "Code déjà présent dans $APP_DIR (pas un dépôt git, utilisé tel quel)"
else
  git clone -q --branch "$BRANCH" "$REPO_URL" "$APP_DIR"
  ok "Cloné ($(git -C "$APP_DIR" rev-parse --short HEAD))"
fi
cd "$APP_DIR"

# ---------- 3. État de Courtside avant ----------
COURTSIDE_BEFORE="$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 "https://$DOMAIN/" || echo 000)"

# ---------- 4. Build + démarrage ----------
say "Construction et démarrage du conteneur"
docker compose -f "$COMPOSE_FILE" up -d --build

say "Attente de l'état healthy"
for i in $(seq 1 30); do
  STATUS="$(docker inspect plan-me --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' 2>/dev/null || echo absent)"
  [ "$STATUS" = "healthy" ] && break
  sleep 3
done
[ "$STATUS" = "healthy" ] && ok "plan-me : healthy" || { docker logs --tail 50 plan-me || true; die "plan-me n'est pas healthy (état : $STATUS)"; }

# ---------- 5. Vérifications ----------
say "Vérifications publiques"
sleep 3
REDIR="$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' --max-time 15 "https://$DOMAIN/planning" || true)"
HEALTH="$(curl -s --max-time 15 "https://$DOMAIN/planning/api/health" || true)"
COURTSIDE_AFTER="$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 "https://$DOMAIN/" || echo 000)"
echo "  /planning            -> $REDIR"
echo "  /planning/api/health -> $HEALTH"
echo "  /  (Courtside)       -> avant $COURTSIDE_BEFORE, après $COURTSIDE_AFTER"

if [ "$COURTSIDE_BEFORE" != "000" ] && [ "$COURTSIDE_AFTER" != "$COURTSIDE_BEFORE" ]; then
  warn "Courtside a changé de comportement : retrait de plan-me par sécurité"
  docker compose -f "$COMPOSE_FILE" down
  die "plan-me arrêté. Courtside devrait être revenu à la normale."
fi

if echo "$HEALTH" | grep -q '"ok":true'; then
  ok "plan-me est en ligne : https://$DOMAIN/planning/"
else
  warn "Le conteneur tourne mais /planning/api/health ne répond pas encore (certificat ou routage Traefik en cours ?)."
  warn "Réessayez dans une minute : curl -s https://$DOMAIN/planning/api/health"
  warn "Logs Traefik : docker logs --tail 50 $TRAEFIK_CT"
fi
