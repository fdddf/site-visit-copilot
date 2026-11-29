#!/usr/bin/env bash
# Deploys to Google Cloud: Cloud Run (app and worker), Cloud SQL (Postgres), Cloud Storage (files), Secret Manager (keys).
#
#   PROJECT=my-project ADMIN_EMAIL=me@company.com ./deploy/gcp.sh
#
# This creates billable resources: the database and one always-on instance cost money until you delete them.
# If you may not change the project's IAM policy (common in lab projects), set SERVICE_ACCOUNT to an existing account
# that can connect to Cloud SQL, such as PROJECT_NUMBER-compute@developer.gserviceaccount.com. That default account
# often has the broad Editor role, so use it for demos only.
#
# It can be run again to deploy a new version. Existing secrets are kept, unless UPDATE_SECRETS=1 copies .env again.
set -euo pipefail
cd "$(dirname "$0")/.."

: "${PROJECT:?Set PROJECT to the Google Cloud project id}"
: "${ADMIN_EMAIL:?Set ADMIN_EMAIL to the email address for the first login}"
REGION="${REGION:-europe-west3}"
NAME=site-visit
BUCKET="${PROJECT}-${NAME}-files"
ACCOUNT="${SERVICE_ACCOUNT:-${NAME}-app@${PROJECT}.iam.gserviceaccount.com}"
INSTANCE="${PROJECT}:${REGION}:${NAME}-db"
g() { gcloud --project "$PROJECT" --quiet "$@"; }

read -r -p "Create or update billable resources in project '$PROJECT' ($REGION)? Type yes: " answer
[[ "$answer" == yes ]] || exit 1

g services enable run.googleapis.com sqladmin.googleapis.com secretmanager.googleapis.com storage.googleapis.com \
  cloudbuild.googleapis.com artifactregistry.googleapis.com

if [[ -z "${SERVICE_ACCOUNT:-}" ]]; then
  # The app's own identity. It may only reach its database, its bucket and its own secrets.
  g iam service-accounts describe "$ACCOUNT" >/dev/null 2>&1 || g iam service-accounts create "${NAME}-app"
  g projects add-iam-policy-binding "$PROJECT" --member "serviceAccount:$ACCOUNT" --role roles/cloudsql.client --condition None >/dev/null
fi

if ! g storage buckets describe "gs://$BUCKET" >/dev/null 2>&1; then
  g storage buckets create "gs://$BUCKET" --location "$REGION" --uniform-bucket-level-access --public-access-prevention
fi
# Also for a bucket that already existed: customer photos must never become public.
g storage buckets update "gs://$BUCKET" --uniform-bucket-level-access --public-access-prevention >/dev/null
g storage buckets add-iam-policy-binding "gs://$BUCKET" --member "serviceAccount:$ACCOUNT" --role roles/storage.objectUser >/dev/null

has_secret() { g secrets describe "$1" >/dev/null 2>&1; }
# Values go through stdin, so they don't show up in the process list or the shell history.
save_secret() {
  has_secret "$1" || g secrets create "$1" --replication-policy user-managed --locations "$REGION" >/dev/null
  g secrets versions add "$1" --data-file=- >/dev/null
  g secrets add-iam-policy-binding "$1" --member "serviceAccount:$ACCOUNT" --role roles/secretmanager.secretAccessor >/dev/null
}

if ! g sql instances describe "${NAME}-db" >/dev/null 2>&1; then
  echo "Creating the database. This takes several minutes."
  g sql instances create "${NAME}-db" --database-version POSTGRES_17 --edition enterprise --tier db-g1-small --region "$REGION" \
    --storage-size 10 --backup --ssl-mode ENCRYPTED_ONLY
fi
g sql databases describe app --instance "${NAME}-db" >/dev/null 2>&1 || g sql databases create app --instance "${NAME}-db"
if ! has_secret "${NAME}-database-url"; then
  password="$(openssl rand -hex 24)"
  # create fails if the user is left over from an interrupted run; then only its password is replaced.
  g sql users create app --instance "${NAME}-db" --password "$password" 2>/dev/null ||
    g sql users set-password app --instance "${NAME}-db" --password "$password"
  printf 'postgres://app:%s@localhost/app?host=/cloudsql/%s' "$password" "$INSTANCE" | save_secret "${NAME}-database-url"
fi
has_secret "${NAME}-admin-password" || openssl rand -base64 18 | tr -d '\n' | save_secret "${NAME}-admin-password"

secrets="DATABASE_URL=${NAME}-database-url:latest,ADMIN_PASSWORD=${NAME}-admin-password:latest"
for key in GEMINI_API_KEY GRADIUM_API_KEY TAVILY_API_KEY VONAGE_API_KEY VONAGE_API_SECRET CLICKHOUSE_URL CLICKHOUSE_USER CLICKHOUSE_PASSWORD; do
  secret="${NAME}-$(tr 'A-Z_' 'a-z-' <<<"$key")"
  value="$(sed -n "s/^${key}=//p" .env | tail -1)"
  if [[ -n "$value" ]] && { [[ "${UPDATE_SECRETS:-}" == 1 ]] || ! has_secret "$secret"; }; then
    printf '%s' "$value" | save_secret "$secret"
  fi
  if has_secret "$secret"; then secrets+=",${key}=${secret}:latest"; fi
done

# CPU stays on and one instance keeps running, because the worker runs next to the web server. The login limits are
# kept in memory, so there is exactly one instance. The app checks every login itself, so Cloud Run allows all traffic.
g run deploy "$NAME" --source . --region "$REGION" --service-account "$ACCOUNT" --add-cloudsql-instances "$INSTANCE" \
  --set-secrets "$secrets" --set-env-vars "GCS_BUCKET=$BUCKET,ADMIN_EMAIL=$ADMIN_EMAIL,SEED_DEMO=${SEED_DEMO:-0}" \
  --min-instances 1 --max-instances 1 --no-cpu-throttling --memory 2Gi --cpu 2 --timeout 3600 --allow-unauthenticated

echo
echo "App:      $(g run services describe "$NAME" --region "$REGION" --format 'value(status.url)')"
echo "Email:    $ADMIN_EMAIL"
echo "Password: run  gcloud --project $PROJECT secrets versions access latest --secret ${NAME}-admin-password"
