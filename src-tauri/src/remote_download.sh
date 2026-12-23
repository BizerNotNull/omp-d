# One-shot download run through `sh -c` on the SSH host.
# Positional argument: path. The raw file bytes go to stdout.
p=$1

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

if [ ! -f "$p" ]; then
  echo "File not found on this SSH host. Temporary files may have expired or exist only in a separate sandbox." >&2
  exit 1
fi

exec cat "$p"