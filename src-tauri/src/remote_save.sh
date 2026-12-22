# One-shot save run through `sh -c` on the SSH host.
# Positional arguments: path, expected version, expected byte count.
# New contents arrive on stdin. Exit code 3 reports a version conflict.
p=$1
version=$2
expected=$3

unset CDPATH
case $p in
  "~") p=$HOME ;;
  "~/"*)
    if [ -z "$HOME" ]; then
      echo "Cannot resolve the home directory on the remote host." >&2
      exit 2
    fi
    p=${HOME%/}/${p#"~/"} ;;
  /*) ;;
  *)
    echo "Enter an absolute remote file path." >&2
    exit 2 ;;
esac

if [ -z "$p" ]; then
  echo "Enter an absolute remote file path." >&2
  exit 2
fi

case $expected in
  ''|*[!0-9]*)
    echo "Cannot verify the remote file contents." >&2
    exit 2 ;;
esac

if [ -L "$p" ]; then
  echo "Saving through a symbolic link is not supported." >&2
  exit 1
fi
if [ ! -f "$p" ]; then
  echo "Cannot save the remote file." >&2
  exit 1
fi
if [ ! -w "$p" ]; then
  echo "The remote file is read-only." >&2
  exit 1
fi

remote_version() {
  if command -v sha256sum >/dev/null 2>&1; then
    printf 'sha256:%s' "$(sha256sum < "$1" | cut -d ' ' -f 1)"
  elif command -v shasum >/dev/null 2>&1; then
    printf 'sha256:%s' "$(shasum -a 256 < "$1" | cut -d ' ' -f 1)"
  else
    sum=$(cksum < "$1") || return 1
    printf 'cksum:%s:%s' "${sum%% *}" "${sum##* }"
  fi
}

current=$(remote_version "$p") || {
  echo "Cannot read the remote file version." >&2
  exit 1
}
if [ "$current" != "$version" ]; then
  echo "The remote file changed since it was opened." >&2
  exit 3
fi

dir=${p%/*}
if [ -z "$dir" ]; then
  dir=/
fi
tmp=$(mktemp "$dir/.ompd-save.XXXXXX") || {
  echo "Cannot create a remote temporary file." >&2
  exit 1
}
trap 'rm -f "$tmp"' EXIT HUP INT TERM
cp -p "$p" "$tmp" 2>/dev/null || :
if ! cat > "$tmp"; then
  echo "Cannot write the remote file." >&2
  exit 1
fi

received=$(wc -c < "$tmp" | tr -d ' ')
case $received in
  ''|*[!0-9]*)
    echo "Cannot verify the remote file contents." >&2
    exit 1 ;;
esac
if [ "$received" != "$expected" ]; then
  echo "The remote file was not received completely." >&2
  exit 1
fi

current=$(remote_version "$p") || {
  echo "Cannot read the remote file version." >&2
  exit 1
}
if [ "$current" != "$version" ]; then
  echo "The remote file changed since it was opened." >&2
  exit 3
fi
if ! mv -f "$tmp" "$p"; then
  echo "Cannot replace the remote file." >&2
  exit 1
fi
exit 0