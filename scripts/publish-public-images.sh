#!/usr/bin/env bash
# Copies release images from GHCR (primary, private) to Socio's public
# registry, dcr.socio.sh (anonymous pulls), byte for byte, and checks the
# copy. The release workflow (.github/workflows/release-images.yml, job
# publish-public) runs it for each image once the tag is verified; run it by
# hand for a tag that already exists:
#
#   scripts/publish-public-images.sh <tag> [image ...]     (all five images)
#
# Needs regctl on PATH, and curl, jq and sha256sum. Logins come from the
# environment when set, otherwise from regctl's own (`regctl registry login`):
#   GHCR_USERNAME, GHCR_TOKEN                          read the source
#   SOCIO_REGISTRY_USERNAME, SOCIO_REGISTRY_PASSWORD   push to the mirror
# SOURCE (ghcr.io/erden-sh) and TARGET (dcr.socio.sh/erden-sh) override the
# repositories' prefixes.
#
# The public registry is a Worker in front of R2, and a Worker takes request
# bodies of about 100 MB at most, so `docker push`, buildx and crane fail on
# large layers. regctl uploads blobs in 50 MB chunks instead. It copies the
# multi-platform index and the buildx attestation manifests unchanged, so the
# public tag has the same index digest as GHCR's. The registry has no
# referrers API; attestations resolve through the index.
#
# For each image it checks that the public tag's digest equals GHCR's, then
# fetches the index by digest with no credentials at all (plain curl), checks
# the body hashes to that digest, and checks every manifest it lists answers
# anonymously too. A successful `docker login dcr.socio.sh` proves nothing:
# /v2/ is anonymous, so any password "logs in".
set -euo pipefail

usage() {
  sed -n 's/^#   scripts/scripts/p' "$0" >&2
  exit 2
}

[ $# -ge 1 ] || usage
case $1 in -h | --help) usage ;; esac

tag=$1
shift
[[ "$tag" =~ ^v[0-9][0-9A-Za-z._-]*$ ]] || { echo "FAIL: '$tag' is not a release tag (vX.Y.Z)" >&2; exit 2; }

all=(company-brain company-brain-apps company-brain-coding-git socio-coding company-brain-supervisor)
images=("$@")
[ ${#images[@]} -gt 0 ] || images=("${all[@]}")
for img in "${images[@]}"; do
  [[ " ${all[*]} " == *" $img "* ]] || { echo "FAIL: '$img' is not a release image (${all[*]})" >&2; exit 2; }
done

source_prefix=${SOURCE:-ghcr.io/erden-sh}
target_prefix=${TARGET:-dcr.socio.sh/erden-sh}
source_host=${source_prefix%%/*}
target_host=${target_prefix%%/*}
# 50 MB: under the Worker's body cap with room to spare.
chunk=52428800

for tool in regctl curl jq sha256sum; do
  command -v "$tool" > /dev/null || { echo "FAIL: $tool is not on PATH" >&2; exit 1; }
done

if [ -n "${GHCR_USERNAME:-}" ] && [ -n "${GHCR_TOKEN:-}" ]; then
  printf '%s' "$GHCR_TOKEN" | regctl registry login "$source_host" -u "$GHCR_USERNAME" --pass-stdin
fi
if [ -n "${SOCIO_REGISTRY_USERNAME:-}" ] && [ -n "${SOCIO_REGISTRY_PASSWORD:-}" ]; then
  printf '%s' "$SOCIO_REGISTRY_PASSWORD" | regctl registry login "$target_host" -u "$SOCIO_REGISTRY_USERNAME" --pass-stdin
fi
regctl registry set "$target_host" --blob-chunk "$chunk" --blob-max "$chunk"

accept=(
  -H 'Accept: application/vnd.oci.image.index.v1+json'
  -H 'Accept: application/vnd.docker.distribution.manifest.list.v2+json'
  -H 'Accept: application/vnd.oci.image.manifest.v1+json'
  -H 'Accept: application/vnd.docker.distribution.manifest.v2+json'
)
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT

for img in "${images[@]}"; do
  src="$source_prefix/$img:$tag"
  dst="$target_prefix/$img:$tag"
  echo "## $img:$tag"

  want=$(regctl image digest "$src")
  [[ "$want" =~ ^sha256:[0-9a-f]{64}$ ]] || { echo "FAIL: no digest for $src" >&2; exit 1; }
  echo "  source: $src@$want"

  regctl image copy "$src" "$dst"

  got=$(regctl image digest "$dst")
  [ "$got" = "$want" ] || { echo "FAIL: $dst is $got, but $src is $want" >&2; exit 1; }
  echo "  public: $dst@$got (same digest)"

  # Anonymous pull by digest: plain curl, no credentials of any kind.
  base="https://$target_host/v2/${target_prefix#*/}/$img/manifests"
  curl -fsSL --proto '=https' "${accept[@]}" -o "$work/index.json" "$base/$want" \
    || { echo "FAIL: $dst@$want can't be fetched without a login" >&2; exit 1; }
  body="sha256:$(sha256sum "$work/index.json" | cut -d' ' -f1)"
  [ "$body" = "$want" ] || { echo "FAIL: the anonymous $dst@$want hashes to $body" >&2; exit 1; }
  # Each platform image and attestation the index lists, by digest.
  for child in $(jq -r '.manifests[]?.digest' "$work/index.json"); do
    code=$(curl -sSL --proto '=https' -I "${accept[@]}" -o /dev/null -w '%{http_code}' "$base/$child")
    [ "$code" = 200 ] || { echo "FAIL: $dst's manifest $child answers $code without a login" >&2; exit 1; }
  done
  echo "  anonymous pull by digest: ok"

  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
    echo "\`$dst@$got\`" >> "$GITHUB_STEP_SUMMARY"
  fi
done
