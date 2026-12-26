#!/usr/bin/env bash
set -euo pipefail
umask 022
: "${OLM_APT_SIGNING_KEY:?Set OLM_APT_SIGNING_KEY to the repository signing key fingerprint}"
if [[ $# -lt 2 || -e "$1" ]]; then
  printf 'Usage: bash sign-apt.sh /path/to/new/staging-directory package.deb [package.deb ...]\n' >&2
  exit 2
fi
output=$1
shift
partial=$(mktemp -d -- "${output}.partial.XXXXXXXX")
trap 'rm -rf -- "$partial"' EXIT
mkdir "$partial/pool"
for artifact in "$@"; do
  if [[ "$artifact" != *.deb || -e "$partial/pool/${artifact##*/}" ]]; then
    printf 'Expected Debian packages with distinct filenames\n' >&2
    exit 2
  fi
  dpkg-deb --info "$artifact" >/dev/null
  install -m 644 -- "$artifact" "$partial/pool/"
done
(
  cd -- "$partial"
  apt-ftparchive packages pool > Packages
  gzip -cn Packages > Packages.gz
  apt-ftparchive -o APT::FTPArchive::Release::Origin='OpenLiveMessenger' \
    -o APT::FTPArchive::Release::Label='OpenLiveMessenger' release . > Release.pending
  {
    printf 'Valid-Until: %s\n' "$(date -Ru -d '+30 days')"
    cat Release.pending
  } > Release
  rm Release.pending
  gpg --local-user "$OLM_APT_SIGNING_KEY" --clearsign --output InRelease Release
)
chmod 755 "$partial"
mv -T -- "$partial" "$output"
