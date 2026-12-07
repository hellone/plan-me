# plan-me — planning d'équipe auto-hébergé

Application web de gestion de planning d'équipe, à installer sur votre propre serveur.
Interface en français, un seul conteneur Docker, base de données SQLite intégrée (aucun service externe).

## Fonctionnalités

**Côté manager**
- Planning hebdomadaire par site : une ligne par salarié, une colonne par jour, une ligne « À pourvoir ».
- **Glisser-déposer** des créneaux (déplacer vers un autre jour ou un autre salarié ; **Ctrl/Alt + glisser** pour dupliquer), double-clic pour créer.
- Créneaux de nuit (fin le lendemain), pauses, postes colorés, notes.
- **Brouillon / publication** : les salariés ne voient que les créneaux publiés ; toute modification repasse le créneau en brouillon.
- **Modèles de semaine** réutilisables (enregistrer une semaine, l'appliquer à une autre, avec ou sans les salariés) et copie de la semaine précédente.
- **Besoins en personnel** (semaine type par site : jour, horaire, poste, effectif) avec suivi de couverture jour par jour.
- **Préférences horaires par salarié** (ex. lundi et mercredi 19h–22h, ou tous les jours 10h–11h30) : simples souhaits que la génération automatique utilise en priorité quand ils correspondent à un besoin et ne posent aucun problème légal, et ignore sinon.
- **Génération automatique** du planning à partir des besoins : affectation selon les postes maîtrisés, les heures de contrat restantes, les disponibilités et indisponibilités, les congés validés et les règles légales. Les besoins impossibles à couvrir sont listés.
- **Alertes légales en temps réel**, recalculées à chaque modification : durée quotidienne et hebdomadaire max, amplitude, repos quotidien, repos hebdomadaire, jours consécutifs, pause obligatoire, chevauchements, salarié en congé, indisponibilité déclarée, heures au-delà du contrat. Seuils réglables (convention collective).
- **Multi-sites** (heures cumulées sur tous les sites, créneaux sur les autres sites visibles) et **multi-postes**.
- Validation des **congés** et des **échanges de créneaux** (avec aperçu des alertes que créerait l'échange).
- Export CSV de la semaine (Excel / paie), impression.
- Mise à jour en direct : si deux managers travaillent en même temps, chacun voit les changements de l'autre.

**Côté salarié** (interface adaptée au mobile, installable comme une application)
- Mon planning (5 semaines à venir) et planning publié de l'équipe.
- Abonnement agenda (lien iCal pour Google Agenda, Apple Calendrier, Outlook).
- Saisie des disponibilités / indisponibilités (récurrentes ou ponctuelles) et de ses préférences horaires.
- Demandes de congés et d'absences.
- Échanges de créneaux : proposer à un collègue précis ou à tout le site, accepter une proposition ; le manager valide.

**Rôles** : administrateur (tout), manager (ses sites), salarié (son espace).

## Installation (Docker)

Prérequis : un serveur Linux avec Docker et le plugin Docker Compose.

```bash
# 1. Copier le dossier sur le serveur, puis :
cd plan-me
cp .env.example .env          # ajustez le port si besoin
docker compose up -d --build

# 2. Ouvrir http://IP-DU-SERVEUR:3000
```

Au premier accès, un écran vous demande de créer le **compte administrateur**. Vous pouvez cocher
« Ajouter des données de démonstration » pour essayer l'outil (comptes de démo : `prenom.nom@demo.fr`,
mot de passe `demo1234`, par ex. `camille.martin@demo.fr` pour un manager, `lucas.bernard@demo.fr` pour un salarié).

### Mise en ligne en HTTPS (recommandé)

Placez l'application derrière un reverse proxy. Exemple avec **Caddy** (certificat HTTPS automatique) :

```
planning.mondomaine.fr {
    reverse_proxy 127.0.0.1:3000
}
```

Exemple **Nginx** :

```nginx
server {
    server_name planning.mondomaine.fr;
    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        # nécessaire pour les mises à jour en direct
        proxy_buffering off;
        proxy_read_timeout 1h;
    }
}
```

Puis dans `.env` : `COOKIE_SECURE=true` et `TRUST_PROXY=true`, et `docker compose up -d`.
Dans ce cas, vous pouvez restreindre le port à la machine locale en remplaçant dans `docker-compose.yml`
`"${PORT:-3000}:3000"` par `"127.0.0.1:${PORT:-3000}:3000"`.

### Derrière un Traefik existant, sur un sous-chemin (ex. `mondomaine.fr/planning`)

Le fichier `docker-compose.traefik.yml` sert plan-me sur `https://courtside-basket.fr/planning` via le Traefik
déjà présent sur le serveur (réseau Docker `n8n_default`, point d'entrée `websecure`, résolveur `mytlschallenge`).
Adaptez le domaine et ces noms si besoin, puis :

```bash
docker compose -f docker-compose.traefik.yml up -d --build
```

La variable `BASE_PATH` (ici `/planning`) indique le sous-chemin ; aucun port n'est ouvert vers l'extérieur.

Ou, en root sur le serveur : `curl -fsSL https://raw.githubusercontent.com/hellone/plan-me/main/installer.sh | bash` (voir plus bas).

### Mise à jour

```bash
docker compose up -d --build
```
Les données sont conservées dans le volume Docker `plan-me-data`.

### Sauvegarde

```bash
docker compose exec plan-me node src/backup.js /data/sauvegarde.db
docker compose cp plan-me:/data/sauvegarde.db ./sauvegarde-$(date +%F).db
```
À programmer par exemple chaque nuit avec `cron`. Pour restaurer : arrêter le conteneur, copier le fichier
vers `/data/planning.db` (`docker compose cp`), redémarrer.

## Installation sans Docker

Node.js 22.13 ou plus récent :

```bash
npm ci --omit=dev
PORT=3000 npm start           # base créée dans ./data/planning.db
```
Utilisez systemd ou pm2 pour le lancer au démarrage.

## Paramètres (variables d'environnement)

| Variable | Défaut | Rôle |
|---|---|---|
| `PORT` | `3000` | Port d'écoute |
| `DB_FILE` | `/data/planning.db` (Docker) | Emplacement de la base SQLite |
| `TZ` | `Europe/Paris` | Fuseau horaire (export agenda) |
| `COOKIE_SECURE` | `false` | `true` si servi en HTTPS |
| `TRUST_PROXY` | `false` | `true` derrière un reverse proxy |
| `BASE_PATH` | (vide) | Sous-chemin, ex. `/planning` |

## Règles légales

Les valeurs par défaut correspondent au Code du travail français (10 h/jour, 48 h/semaine, 11 h de repos
quotidien, 35 h de repos hebdomadaire, 6 jours consécutifs max, 20 min de pause au-delà de 6 h, amplitude 13 h).
Elles se modifient dans **Règles & paramètres** (administrateur) pour refléter votre convention collective.
Les alertes sont une aide : elles ne remplacent pas une vérification juridique.

## Prise en main rapide

1. **Équipe & sites** : créez vos sites, vos postes, puis vos salariés (sites, postes maîtrisés, heures de contrat, mot de passe initial).
2. **Besoins** : décrivez votre semaine type (ex. « Lun→Sam, 9h–13h, Vente, 2 personnes »).
3. **Planning** : « Générer automatiquement », ajustez au glisser-déposer en surveillant les alertes, enregistrez la semaine comme modèle si besoin, puis **Publier**.
4. Communiquez l'adresse du site à vos salariés : ils se connectent avec leur e-mail et le mot de passe fourni, et peuvent le changer dans « Mon compte ».

## Développement

```bash
npm install
npm start      # http://localhost:3000
npm test       # tests du moteur de règles et de l'API
```

Structure : `src/server.js` (API Express), `src/rules.js` (contrôles légaux), `src/planning.js` (couverture, génération
automatique), `src/db.js` (schéma SQLite), `public/` (interface, JavaScript natif sans étape de build).

### Installation sur le serveur (script)

Sur le VPS, en root :

```bash
curl -fsSL https://raw.githubusercontent.com/hellone/plan-me/main/installer.sh | bash
```

Le script vérifie Docker et le réseau `n8n_default`, clone (ou met à jour) le projet dans `/opt/plan-me`, lance `docker-compose.traefik.yml`, puis contrôle `https://courtside-basket.fr/planning/api/health`. Si le site Courtside change de comportement, il retire plan-me automatiquement. Relancer la même commande met l'application à jour.
