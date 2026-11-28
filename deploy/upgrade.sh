#!/usr/bin/env bash
set -Eeuo pipefail
source "$(dirname "$(readlink -f "$0")")/common.sh"
: "${DEPLOY_REPOSITORY:?Set DEPLOY_REPOSITORY to the canonical Git remote.}"
script_directory=$(dirname "$(readlink -f "$0")")
publish_content() {
  GREECE_DANCE_IMAGE=$1 "${DEPLOY_CONTENT_HOOK:-$script_directory/update-info.sh}"
}
prune_old_releases() {
  local keep="${DEPLOY_KEEP_RELEASES:-5}"
  if ! [[ "$keep" =~ ^[0-9]+$ ]] || (( keep < 2 )); then keep=2; fi
  local running_images=""
  running_images=$(podman ps -q --format '{{.ImageID}}' 2>/dev/null || true)
  local asset_root="${GREECE_DANCE_BASEMAP_ROOT:-/var/lib/greece-dance-basemaps}"
  local remove_images
  remove_images=$(python3 - "$DEPLOY_ROOT" "$keep" "$running_images" "$asset_root" <<'PYTHON'
from pathlib import Path
import shutil, sys

deploy_root = Path(sys.argv[1])
keep_count = max(2, int(sys.argv[2]))
running_images = {line.strip() for line in sys.argv[3].splitlines() if line.strip()}
asset_root = Path(sys.argv[4])

releases_dir = deploy_root / "releases"
if not releases_dir.is_dir():
    sys.exit(0)

def resolve_link(name):
    link = deploy_root / name
    if link.exists() or link.is_symlink():
        try:
            return link.resolve()
        except OSError:
            return None
    return None

current = resolve_link("current")
previous = resolve_link("previous")
entries = [p for p in releases_dir.iterdir() if p.is_dir() and not p.name.startswith(".")]
entries.sort(key=lambda p: (p.stat().st_mtime, p.name), reverse=True)

keep = []
for pinned in (current, previous):
    if pinned and pinned.parent == releases_dir and pinned.is_dir() and pinned not in keep:
        keep.append(pinned)
for entry in entries:
    if len(keep) >= keep_count:
        break
    if entry not in keep:
        keep.append(entry)

keep_set = set(keep)
def read_text(path):
    try:
        return path.read_text().strip()
    except OSError:
        return ""

protected_images = set(running_images)
protected_basemaps = set()
for d in keep:
    img = read_text(d / ".container-image")
    if img:
        protected_images.add(img)
        if img.startswith("sha256:"):
            protected_images.add(img[7:])
            protected_images.add(img[7:19])
    bm = read_text(d / ".basemap-version")
    if bm:
        protected_basemaps.add(bm)

removable_images = []
for entry in entries:
    if entry in keep_set:
        continue
    img = read_text(entry / ".container-image")
    if img and img not in protected_images and img.removeprefix("sha256:") not in protected_images:
        if img not in removable_images:
            removable_images.append(img)
    shutil.rmtree(entry, ignore_errors=True)

# Prune unused basemap versions/<hash> (never touching cache/).
versions_dir = asset_root / "versions"
if versions_dir.is_dir() and protected_basemaps:
    for item in versions_dir.iterdir():
        if item.name in protected_basemaps:
            continue
        if item.is_dir() and (not item.name.startswith(".") or item.name.startswith(".building-")):
            shutil.rmtree(item, ignore_errors=True)

for img in removable_images:
    print(img)
PYTHON
  ) || return 0
  while IFS= read -r img; do
    [[ -n "$img" ]] && podman rmi "$img" >/dev/null 2>&1 || true
  done <<< "$remove_images"
  podman container prune -f >/dev/null 2>&1 || true
  podman image prune -f >/dev/null 2>&1 || true
}
git check-ref-format "refs/heads/$DEPLOY_BRANCH" >/dev/null
repository="$DEPLOY_ROOT/repository.git"
# Retain the existing read-only Git SSH identity without giving it Podman access.
repo_git() {
  if [[ "$EUID" == 0 ]] && id greece-deploy >/dev/null 2>&1; then
    runuser -u greece-deploy -- git "$@"
  else git "$@"; fi
}
if [[ "$EUID" == 0 ]] && id greece-deploy >/dev/null 2>&1; then
  install -d -m 0755 -o greece-deploy -g greece-deploy "$repository"
fi
repo_git init --bare "$repository" >/dev/null
repo_git --git-dir="$repository" fetch --no-tags "$DEPLOY_REPOSITORY" "+refs/heads/$DEPLOY_BRANCH:refs/remotes/origin/$DEPLOY_BRANCH"
revision=$(repo_git --git-dir="$repository" rev-parse "refs/remotes/origin/$DEPLOY_BRANCH")
previous=$(readlink -f "$DEPLOY_ROOT/current" || true)
if valid_release "$previous" && [[ -f "$previous/.container-image" && "$(cat "$previous/.release-sha")" == "$revision" ]] && podman image exists "$(cat "$previous/.container-image")"; then
  publish_content "$(cat "$previous/.container-image")"
  prune_old_releases || echo 'Post-upgrade cleanup had warnings; deployment remains active.' >&2
  echo "Already deployed: $revision"
  exit 0
fi
staging=$(mktemp -d "$DEPLOY_ROOT/releases/.staging-XXXXXXXX")
release="$DEPLOY_ROOT/releases/podman-$revision"
switched=false
cleanup() {
  local code=$?
  trap - EXIT
  rm -rf -- "$staging"
  if [[ -n "${legacy_staging:-}" ]]; then rm -rf -- "$legacy_staging"; fi
  if [[ "$code" != 0 && "$switched" == true ]]; then
    echo 'Deployment failed; restoring the previous release.' >&2
    if valid_release "$previous"; then
      switch_link "$previous" current
      "$DEPLOY_RESTART_HOOK" || true
      healthcheck "$(cat "$previous/.release-sha")" || echo 'Previous release restored, but its health check failed. Inspect the service.' >&2
    else
      rm -f "$DEPLOY_ROOT/current"
      echo 'No earlier release exists. Inspect the service before retrying.' >&2
    fi
  fi
  exit "$code"
}
trap cleanup EXIT
build_image() {
  local context=$1 sha=$2 output=$3 keep_bundled=${4:-false}
  local ignorefile="$script_directory/containerignore"
  if [[ "$keep_bundled" == true ]]; then
    # Old host releases still use bundled terrain URLs. Their rollback image
    # must retain those archives even though new releases build them separately.
    ignorefile="$output.ignore"
    python3 - "$script_directory/containerignore" "$ignorefile" <<'PYTHON'
from pathlib import Path
import sys
source, target = map(Path, sys.argv[1:])
target.write_text('\n'.join(line for line in source.read_text().splitlines()
                          if line != 'assets/basemaps/**/*.pmtiles') + '\n')
PYTHON
  fi
  podman build --layers --pull=missing --file "$script_directory/Containerfile" \
    --ignorefile "$ignorefile" \
    --build-arg "RELEASE_SHA=$sha" --build-arg "BASEMAP_VERSION=$(cat "$context/.basemap-version" 2>/dev/null || true)" --iidfile "$output" "$context"
  [[ "$(cat "$output")" =~ ^sha256:[a-f0-9]{64}$ ]] || { echo 'Build did not produce a valid image ID.' >&2; return 1; }
}
repo_git --git-dir="$repository" archive "$revision" | tar -x -C "$staging"
bash "${DEPLOY_BASEMAP_HOOK:-$staging/deploy/build-basemaps.sh}" "$staging"
build_image "$staging" "$revision" "$staging/.container-image"
# Convert a retained host-Node release to an image before switching, so rollback
# also works after migration. Never write into the existing live release.
if valid_release "$previous" && [[ ! -f "$previous/.container-image" ]]; then
  legacy_sha=$(cat "$previous/.release-sha")
  legacy="$DEPLOY_ROOT/releases/legacy-container-$legacy_sha"
  legacy_staging=$(mktemp -d "$DEPLOY_ROOT/releases/.legacy-XXXXXXXX")
  if ! build_image "$previous" "$legacy_sha" "$legacy_staging/.container-image" true; then
    rm -rf "$legacy_staging"
    exit 1
  fi
  printf '%s\n' "$legacy_sha" > "$legacy_staging/.release-sha"
  chmod 0755 "$legacy_staging"
  if [[ -e "$legacy" ]]; then rm -rf "$legacy_staging"; else mv "$legacy_staging" "$legacy"; fi
  previous="$legacy"
fi
printf '%s\n' "$revision" > "$staging/.release-sha"
# mktemp creates a 0700 directory; the separate app account must be able to read it.
chmod 0755 "$staging"
if [[ -e "$release" ]]; then
  # A release with this SHA may remain from an earlier unsuccessful deployment.
  # Never overwrite a release used by current or previous.
  [[ "$(readlink -f "$DEPLOY_ROOT/current" || true)" != "$release" && "$(readlink -f "$DEPLOY_ROOT/previous" || true)" != "$release" ]] || { echo 'Target release is retained for rollback; use rollback.sh.' >&2; exit 1; }
  rm -rf -- "$release"
fi
mv "$staging" "$release"
publish_content "$(cat "$release/.container-image")"
switch_link "$release" current
switched=true
"$DEPLOY_RESTART_HOOK"
healthcheck "$revision"
if valid_release "$previous"; then switch_link "$previous" previous; fi
prune_old_releases || echo 'Post-upgrade cleanup had warnings; deployment remains active.' >&2
echo "Deployed: $revision"
