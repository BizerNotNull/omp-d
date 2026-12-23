# One-shot preview probe run through `sh -c` on the SSH host.
# Positional arguments: path, byte offset (or empty), tail flag, line (or empty).
# Output: six metadata lines (kind, resolved path, size, offset, firstLine,
# version) followed by the raw preview body.
p=$1
off=$2
tail=$3
line=$4
directory_only=$5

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

if [ "$directory_only" = "1" ] && [ ! -d "$p" ]; then
  echo "Enter a remote directory path." >&2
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

if [ -d "$p" ]; then
  if [ ! -r "$p" ] || [ ! -x "$p" ]; then
    echo "Cannot read the remote directory." >&2
    exit 1
  fi
  printf 'directory\n%s\n0\n0\n0\n-\n' "$p"
  if [ "$directory_only" = "1" ]; then
    LC_ALL=C ls -1p "$p" 2>/dev/null | LC_ALL=C grep '/$' | LC_ALL=C sort | head -n 2001
  else
    LC_ALL=C ls -1p "$p" 2>/dev/null | LC_ALL=C sort | head -n 5001
  fi
  exit 0
fi

if [ ! -f "$p" ] || [ ! -r "$p" ]; then
  echo "File not found or not readable on this SSH host. Temporary files may have expired or exist only in a separate sandbox." >&2
  exit 1
fi

size=$(wc -c < "$p" | tr -d ' ')
case $size in
  ''|*[!0-9]*)
    echo "Cannot read the remote file." >&2
    exit 1 ;;
esac

ext=$(printf '%s' "${p##*.}" | tr '[:upper:]' '[:lower:]')
case $ext in
  png|jpg|jpeg|gif|webp|bmp|ico|avif)
    if [ "$size" -le 8388608 ]; then
      printf 'image\n%s\n%s\n0\n0\n-\n' "$p" "$size"
      base64 < "$p"
      exit 0
    fi ;;
esac

if head -c 8192 "$p" | od -An -tx1 | grep -q ' 00'; then
  printf 'binary\n%s\n%s\n0\n0\n-\n' "$p" "$size"
  exit 0
fi

start=0
first=1
if [ "$tail" = "1" ]; then
  if [ "$size" -gt 270336 ]; then
    start=$((size - 270336))
    remaining=$((size - start))
    firstlen=$(tail -c +$((start + 1)) "$p" | head -n 1 | wc -c | tr -d ' ')
    if [ "$firstlen" -lt "$remaining" ]; then
      start=$((start + firstlen))
    fi
  fi
elif [ -n "$line" ]; then
  case $line in
    *[!0-9]*)
      echo "Enter a one-based remote line number." >&2
      exit 2 ;;
  esac
  if [ "$line" -eq 0 ]; then
    echo "Enter a one-based remote line number." >&2
    exit 2
  fi
  if [ "$size" -le 270336 ]; then
    start=0
    first=1
  else
    if [ "$line" -gt 1 ]; then
      start=$(head -n $((line - 1)) "$p" | wc -c | tr -d ' ')
    fi
    first=$line
  fi
else
  case $off in
    ''|*[!0-9]*) start=0 ;;
    *) start=$off ;;
  esac
  if [ "$start" -gt "$size" ]; then
    start=$size
  fi
fi

if [ "$tail" = "1" ] || [ -z "$line" ]; then
  if [ "$start" -gt 0 ]; then
    count=$(head -c "$start" "$p" | tr -cd '\012' | wc -c | tr -d ' ')
    first=$((count + 1))
  else
    first=1
  fi
fi

ver=-
if [ "$start" = "0" ] && [ "$size" -le 270336 ]; then
  ver=$(remote_version "$p") || ver=-
fi

printf 'text\n%s\n%s\n%s\n%s\n%s\n' "$p" "$size" "$start" "$first" "$ver"
tail -c +$((start + 1)) "$p" | head -c 270336
exit 0